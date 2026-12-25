const mongoose = require('mongoose');
const Model = require('../../models/index');
const functions = require('../../common/functions');
const {
  BUILTIN_ASSESSMENT_FORMS,
  LOCKED_FORM_CODE,
} = require('../../common/assessmentFormCatalog');
const { normalizeFormSchema } = require('./assessmentFormAi.service');

let seedPromise = null;

const ensureBuiltInFormsSeeded = async () => {
  if (!seedPromise) {
    seedPromise = (async () => {
      const existing = await Model.AssessmentFormTemplateModel.find({
        code: { $in: BUILTIN_ASSESSMENT_FORMS.map((f) => f.code) },
      }).select('code locked status isDefault').lean();
      const byCode = new Map(existing.map((doc) => [doc.code, doc]));

      const ops = [];
      BUILTIN_ASSESSMENT_FORMS.forEach((item) => {
        const found = byCode.get(item.code);
        if (!found) {
          ops.push({
            insertOne: {
              document: {
                code: item.code,
                title: item.title,
                short: item.short,
                description: item.description,
                kind: 'builtin',
                locked: Boolean(item.locked),
                status: 'Active',
                isDefault: true,
                assignedAgencyIds: [],
                sortOrder: item.sortOrder,
                version: 1,
              },
            },
          });
        } else if (item.code === LOCKED_FORM_CODE && (!found.locked || found.status !== 'Active' || !found.isDefault)) {
          ops.push({
            updateOne: {
              filter: { code: LOCKED_FORM_CODE },
              update: { $set: { locked: true, status: 'Active', isDefault: true } },
            },
          });
        }
      });

      if (ops.length) {
        await Model.AssessmentFormTemplateModel.bulkWrite(ops, { ordered: false });
      }
    })().catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
};

const toObjectId = (value) => {
  if (!value) return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (!mongoose.Types.ObjectId.isValid(String(value))) return null;
  return new mongoose.Types.ObjectId(String(value));
};

const formatForm = (doc) => {
  const item = functions.toClientDoc(doc);
  if (!item) return null;
  item.assignedAgencyIds = Array.isArray(doc.assignedAgencyIds)
    ? doc.assignedAgencyIds.map((id) => String(id?._id || id))
    : [];
  item.locked = Boolean(doc.locked || doc.code === LOCKED_FORM_CODE);
  item.schema = doc.formSchema || item.formSchema || item.schema || null;
  delete item.formSchema;
  if (item.locked) {
    item.status = 'Active';
    item.isDefault = true;
  }
  return item;
};

const listAdminForms = async (req, query = {}) => {
  await ensureBuiltInFormsSeeded();
  const filter = {};
  if (query.status && query.status !== 'All') {
    filter.status = query.status;
  }
  if (query.kind && query.kind !== 'All') {
    filter.kind = query.kind;
  }
  if (query.search && String(query.search).trim()) {
    const rx = new RegExp(String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ code: rx }, { title: rx }, { short: rx }, { description: rx }];
  }

  const [docs, allDocs, agencies] = await Promise.all([
    Model.AssessmentFormTemplateModel.find(filter).sort({ sortOrder: 1, code: 1 }).lean(),
    Model.AssessmentFormTemplateModel.find({}).select('status isDefault kind').lean(),
    Model.AgencyModel.find({ status: { $ne: 'Deleted' } })
      .select('name email status')
      .sort({ name: 1 })
      .lean(),
  ]);

  const stats = {
    total: allDocs.length,
    active: allDocs.filter((d) => d.status === 'Active').length,
    disabled: allDocs.filter((d) => d.status === 'Disabled').length,
    defaults: allDocs.filter((d) => d.status === 'Active' && d.isDefault).length,
    custom: allDocs.filter((d) => d.kind === 'custom').length,
  };

  return {
    items: docs.map(formatForm),
    stats,
    agencies: agencies.map((a) => ({
      id: String(a._id),
      name: a.name || '',
      email: a.email || '',
      status: a.status || 'Active',
    })),
  };
};

const nextCustomFormCode = async () => {
  const existing = await Model.AssessmentFormTemplateModel.find({ kind: 'custom' })
    .select('code')
    .lean();
  let maxNum = 100;
  existing.forEach((doc) => {
    const match = String(doc.code || '').match(/^C-(\d+)$/i);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  });
  return `C-${maxNum + 1}`;
};

const getAdminFormById = async (req, id) => {
  await ensureBuiltInFormsSeeded();
  const doc = await Model.AssessmentFormTemplateModel.findById(id).lean();
  if (!doc) throw new Error('Assessment form not found');
  return formatForm(doc);
};

const createCustomForm = async (req, payload = {}) => {
  await ensureBuiltInFormsSeeded();
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('Form title is required');

  const rawCode = String(payload.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const code = rawCode || await nextCustomFormCode();
  const dup = await Model.AssessmentFormTemplateModel.findOne({ code }).select('_id').lean();
  if (dup) throw new Error(`Form code "${code}" already exists`);

  const status = ['Active', 'Disabled', 'Draft'].includes(payload.status) ? payload.status : 'Draft';
  const assignedAgencyIds = Array.isArray(payload.assignedAgencyIds)
    ? [...new Set(payload.assignedAgencyIds.map(toObjectId).filter(Boolean).map(String))].map((aid) => new mongoose.Types.ObjectId(aid))
    : [];

  const doc = await Model.AssessmentFormTemplateModel.create({
    code,
    title,
    short: String(payload.short || title).trim().slice(0, 40),
    description: String(payload.description || '').trim(),
    kind: 'custom',
    locked: false,
    status,
    isDefault: Boolean(payload.isDefault),
    assignedAgencyIds,
    sortOrder: Number.isFinite(Number(payload.sortOrder)) ? Number(payload.sortOrder) : 100,
    version: 1,
    formSchema: normalizeFormSchema(payload.schema || {}),
    sourceFile: payload.sourceFile || null,
    createdByAdminId: req.admin?._id || null,
    updatedByAdminId: req.admin?._id || null,
  });

  return formatForm(doc);
};

const updateAdminForm = async (req, id, payload = {}) => {
  await ensureBuiltInFormsSeeded();
  const doc = await Model.AssessmentFormTemplateModel.findById(id);
  if (!doc) throw new Error('Assessment form not found');

  const isLocked = Boolean(doc.locked || doc.code === LOCKED_FORM_CODE);

  if (payload.status !== undefined) {
    if (isLocked && payload.status !== 'Active') {
      throw new Error('Form 110 (Physical Assessment) is required and cannot be disabled');
    }
    if (!['Active', 'Disabled', 'Draft'].includes(payload.status)) {
      throw new Error('Invalid form status');
    }
    doc.status = payload.status;
  }

  if (payload.isDefault !== undefined) {
    if (isLocked && !payload.isDefault) {
      throw new Error('Form 110 (Physical Assessment) must remain a default form for all agencies');
    }
    doc.isDefault = Boolean(payload.isDefault);
  }

  if (Array.isArray(payload.assignedAgencyIds)) {
    const unique = [...new Set(payload.assignedAgencyIds.map(toObjectId).filter(Boolean).map(String))];
    doc.assignedAgencyIds = unique.map((aid) => new mongoose.Types.ObjectId(aid));
  }

  if (payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))) {
    doc.sortOrder = Number(payload.sortOrder);
  }

  if (doc.kind === 'custom') {
    if (payload.title !== undefined && String(payload.title).trim()) {
      doc.title = String(payload.title).trim();
    }
    if (payload.short !== undefined) {
      doc.short = String(payload.short || doc.title).trim().slice(0, 40);
    }
    if (payload.description !== undefined) {
      doc.description = String(payload.description || '').trim();
    }
    if (payload.schema !== undefined) {
      doc.formSchema = normalizeFormSchema(payload.schema);
      doc.markModified('formSchema');
      if (doc.status === 'Active') {
        doc.version = (Number(doc.version) || 1) + 1;
      }
    }
  }

  if (req.admin?._id) {
    doc.updatedByAdminId = req.admin._id;
  }

  await doc.save();
  return formatForm(doc);
};

const listAgencyAvailableForms = async (req, query = {}) => {
  await ensureBuiltInFormsSeeded();
  const account = req.agency_owner || req.hr;
  const agencyId = account?.agencyId?._id || account?.agencyId;
  if (!agencyId) throw new Error('Agency not found for this account');

  const agencyOid = toObjectId(agencyId);
  const filter = {
    status: 'Active',
    $or: [
      { isDefault: true },
      { assignedAgencyIds: agencyOid },
      { code: LOCKED_FORM_CODE },
    ],
  };

  if (query.search && String(query.search).trim()) {
    const rx = new RegExp(String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$and = [{ $or: [{ code: rx }, { title: rx }, { short: rx }, { description: rx }] }];
  }

  const docs = await Model.AssessmentFormTemplateModel.find(filter)
    .sort({ sortOrder: 1, code: 1 })
    .lean();

  return docs.map(formatForm);
};

const getDefaultPacketFormsForAgency = async (agencyId) => {
  await ensureBuiltInFormsSeeded();
  const agencyOid = toObjectId(agencyId);
  const docs = await Model.AssessmentFormTemplateModel.find({
    status: 'Active',
    $or: [
      { isDefault: true },
      { assignedAgencyIds: agencyOid },
      { code: LOCKED_FORM_CODE },
    ],
  })
    .sort({ sortOrder: 1, code: 1 })
    .lean();

  const now = new Date();
  const entries = docs.map((d) => ({
    code: d.code,
    version: d.version || 1,
    status: 'active',
    addedAt: now,
    archivedAt: null,
  }));

  if (!entries.some((e) => e.code === LOCKED_FORM_CODE)) {
    entries.unshift({
      code: LOCKED_FORM_CODE,
      version: 1,
      status: 'active',
      addedAt: now,
      archivedAt: null,
    });
  }

  return entries;
};

module.exports = {
  ensureBuiltInFormsSeeded,
  listAdminForms,
  getAdminFormById,
  createCustomForm,
  updateAdminForm,
  listAgencyAvailableForms,
  getDefaultPacketFormsForAgency,
  formatForm,
};
