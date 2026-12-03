const Model = require('../../models/index');
const constants = require('../../common/constants');
const functions = require('../../common/functions');
const { buildUploadUrl } = require('../../common/candidateHelpers');
const { resolveProfilePicPath } = require('../../common/profilePicUpload');
const {
  assertEmailGloballyAvailable,
  assertLoginIdentifiersAvailable,
} = require('../../common/emailAvailability');
const { sendCandidateCustomEmail } = require('../common/mail.service');
const NotificationService = require('../common/notification.service');
const {
  DEFAULT_REGULAR_WEEKLY_HOURS,
  normalizeRegularWeeklyHours,
  normalizeMoneyRate,
  weekStartKey,
  overtimeAcrossWeeks,
  withOvertimePay,
} = require('../../common/caregiverOvertime');

function currentWeekKeys() {
  const today = new Date().toISOString().slice(0, 10);
  const from = weekStartKey(today);
  const start = new Date(`${from}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() + 6);
  return { from, to: start.toISOString().slice(0, 10) };
}

function visitWorkedHours(visit) {
  const minutes = Number(visit.billableMinutes || 0);
  if (minutes > 0) return minutes / 60;
  if (visit.checkInAt && visit.checkOutAt) {
    const ms = new Date(visit.checkOutAt) - new Date(visit.checkInAt);
    if (ms > 0) return ms / 3600000;
  }
  return 0;
}

const getAgencyAccount = (req) => req.agency_owner || req.hr;

const getAgencyId = (req) => {
  const account = getAgencyAccount(req);
  const agencyId = account?.agencyId?._id || account?.agencyId;
  if (!agencyId) throw new Error('Agency not found for this account');
  return agencyId;
};

const resolveAgencyName = async (agencyId) => {
  if (!agencyId) return '';
  if (agencyId.name) return agencyId.name;
  const agency = await Model.AgencyModel.findById(agencyId).select('name');
  return agency?.name || '';
};

const resolveJobContext = async (account, agencyId) => {
  if (account.sourceJobPostId) {
    const job = await Model.JobPostModel.findById(account.sourceJobPostId).select('jobTitle');
    if (job) {
      return { jobId: job._id, jobTitle: job.jobTitle };
    }
  }

  const appByCaregiver = await Model.CandidateApplicationModel.findOne({
    agencyId,
    caregiverAccountId: account._id,
    status: 'Hired',
  }).populate('jobPostId');

  if (appByCaregiver?.jobPostId) {
    return {
      jobId: appByCaregiver.jobPostId._id,
      jobTitle: appByCaregiver.jobPostId.jobTitle,
      candidateId: appByCaregiver.candidateId,
      backfill: true,
    };
  }

  const candidate = account.candidateId
    ? await Model.CandidateModel.findById(account.candidateId)
    : await Model.CandidateModel.findOne({ agencyId, email: account.email });

  if (candidate) {
    const hiredApp = await Model.CandidateApplicationModel.findOne({
      agencyId,
      candidateId: candidate._id,
      status: 'Hired',
    }).populate('jobPostId');

    if (hiredApp?.jobPostId) {
      return {
        jobId: hiredApp.jobPostId._id,
        jobTitle: hiredApp.jobPostId.jobTitle,
        candidateId: candidate._id,
        backfill: true,
      };
    }
  }

  const jobFromBinding = await Model.JobPostModel.findOne({
    agencyId,
    'hiredBindings.caregiverAccountId': account._id,
  }).select('jobTitle');

  if (jobFromBinding) {
    return {
      jobId: jobFromBinding._id,
      jobTitle: jobFromBinding.jobTitle,
      backfill: true,
    };
  }

  return { jobId: null, jobTitle: '', candidateId: candidate?._id || null };
};

const maybeBackfillCaregiverLinks = async (account, context) => {
  if (!context.backfill) return;

  let dirty = false;
  if (context.jobId && !account.sourceJobPostId) {
    account.sourceJobPostId = context.jobId;
    dirty = true;
  }
  if (context.candidateId && !account.candidateId) {
    account.candidateId = context.candidateId;
    dirty = true;
  }
  if (dirty) await account.save();
};

const formatCaregiver = async (account, agencyId, agencyName = '') => {
  const client = functions.toClientDoc(account);
  if (!client) return null;

  client.agencyId = String(account.agencyId?._id || account.agencyId || '');
  client.agencyName = agencyName || await resolveAgencyName(agencyId || account.agencyId);
  client.role = client.role || 'CAREGIVER';
  client.twoFactorEnabled = Boolean(account.twoFactorEnabled);

  const jobContext = await resolveJobContext(account, agencyId);
  await maybeBackfillCaregiverLinks(account, jobContext);

  client.sourceJobId = jobContext.jobId ? String(jobContext.jobId) : '';
  client.source_job_title = jobContext.jobTitle || '';
  client.candidateId = String(account.candidateId || jobContext.candidateId || '');

  let candidate = null;
  const candidateId = account.candidateId || jobContext.candidateId;
  if (candidateId) {
    const doc = await Model.CandidateModel.findById(candidateId);
    if (doc) {
      candidate = {
        id: String(doc._id),
        first_name: doc.firstName,
        last_name: doc.lastName,
        email: doc.email,
        phone: doc.phone || '',
        experience: doc.experience || '',
        profile_pic_url: doc.profilePicPath ? buildUploadUrl(doc.profilePicPath) : '',
      };
    }
  }
  client.candidate = candidate;
  const accountPic = account.profilePicPath
    ? buildUploadUrl(account.profilePicPath)
    : '';
  client.profilePic = accountPic || candidate?.profile_pic_url || '';
  if (!client.phone && candidate?.phone) client.phone = candidate.phone;
  client.experience = candidate?.experience || '';

  const schedules = await Model.VisitScheduleModel.find({
    caregiverAccountId: account._id,
    agencyId,
    status: 'Active',
  }).select('clientId clientName').lean();
  const seenClients = new Set();
  const assignedClients = [];
  schedules.forEach((row) => {
    const id = String(row.clientId || '');
    if (!id || seenClients.has(id)) return;
    seenClients.add(id);
    assignedClients.push({ id, name: row.clientName || '' });
  });
  const missingNames = assignedClients.filter((row) => !row.name).map((row) => row.id);
  if (missingNames.length) {
    const docs = await Model.ClientModel.find({ _id: { $in: missingNames } })
      .select('firstName lastName')
      .lean();
    const names = new Map(
      docs.map((doc) => [String(doc._id), `${doc.firstName || ''} ${doc.lastName || ''}`.trim()]),
    );
    assignedClients.forEach((row) => {
      if (!row.name) row.name = names.get(row.id) || '';
    });
  }
  client.clients = assignedClients.filter((row) => row.name);

  client.regularWeeklyHours = normalizeRegularWeeklyHours(account.regularWeeklyHours);
  client.hourlyPayRate = normalizeMoneyRate(account.hourlyPayRate);
  client.overtimeExtraPerHour = normalizeMoneyRate(account.overtimeExtraPerHour);

  return client;
};

const attachWeekHours = async (client, account, agencyId) => {
  if (!client || !account) return client;
  const limit = normalizeRegularWeeklyHours(account.regularWeeklyHours);
  const hourlyPayRate = normalizeMoneyRate(account.hourlyPayRate);
  const overtimeExtraPerHour = normalizeMoneyRate(account.overtimeExtraPerHour);
  client.regularWeeklyHours = limit;
  client.hourlyPayRate = hourlyPayRate;
  client.overtimeExtraPerHour = overtimeExtraPerHour;
  const { from, to } = currentWeekKeys();
  const weekVisits = await Model.VisitModel.find({
    agencyId,
    caregiverAccountId: account._id,
    scheduledDate: { $gte: from, $lte: to },
    status: { $in: ['Completed', 'InProgress', 'Late', 'Exception'] },
  }).select('scheduledDate billableMinutes checkInAt checkOutAt status').lean();
  client.weekHours = {
    from,
    to,
    ...withOvertimePay(
      overtimeAcrossWeeks(weekVisits, visitWorkedHours, limit),
      hourlyPayRate,
      overtimeExtraPerHour,
    ),
  };
  return client;
};

const getStats = async (req) => {
  const agencyId = getAgencyId(req);
  const list = await Model.AgencyAccountModel.find({ agencyId, role: 'CAREGIVER' });
  return {
    total: list.length,
    active: list.filter((member) => member.status === 'Active').length,
    inactive: list.filter((member) => member.status === 'Inactive').length,
    pending: list.filter((member) => member.status === 'Pending').length,
  };
};

const getAll = async (req, query = {}) => {
  const agencyId = getAgencyId(req);
  const filter = { agencyId, role: 'CAREGIVER' };

  if (query.status && query.status !== 'All') {
    filter.status = query.status;
  }

  if (query.search) {
    const search = String(query.search).trim();
    const regex = new RegExp(search, 'i');
    filter.$or = [
      { fullName: regex },
      { email: regex },
      { userId: regex },
    ];
  }

  const list = await Model.AgencyAccountModel.find(filter).sort({ createdAt: -1 });
  const agencyName = await resolveAgencyName(agencyId);
  return Promise.all(list.map((account) => formatCaregiver(account, agencyId, agencyName)));
};

const getById = async (req, id) => {
  const agencyId = getAgencyId(req);
  const account = await Model.AgencyAccountModel.findOne({ _id: id, agencyId, role: 'CAREGIVER' });
  if (!account) throw new Error(constants.MESSAGE.CAREGIVER.NOT_FOUND);
  const client = await formatCaregiver(account, agencyId);
  return attachWeekHours(client, account, agencyId);
};

const setPassword = async (req, id, password) => {
  const agencyId = getAgencyId(req);
  const account = await Model.AgencyAccountModel.findOne({ _id: id, agencyId, role: 'CAREGIVER' });
  if (!account) throw new Error(constants.MESSAGE.CAREGIVER.NOT_FOUND);

  await account.setPassword(password);
  account.jti = functions.generateRandomStringAndNumbers(20);
  await account.save();

  return formatCaregiver(account, agencyId);
};

const update = async (req, id, payload) => {
  const agencyId = getAgencyId(req);
  const account = await Model.AgencyAccountModel.findOne({ _id: id, agencyId, role: 'CAREGIVER' });
  if (!account) throw new Error(constants.MESSAGE.CAREGIVER.NOT_FOUND);

  if (payload.email || payload.userId) {
    let candidateId = account.candidateId?._id || account.candidateId || null;
    if (!candidateId && account.email) {
      const linked = await Model.CandidateModel.findOne({
        agencyId,
        email: String(account.email).toLowerCase(),
      }).select('_id');
      candidateId = linked?._id || null;
    }
    await assertLoginIdentifiersAvailable({
      email: payload.email !== undefined ? payload.email : account.email,
      userId: payload.userId !== undefined ? payload.userId : account.userId,
      exclude: { accountId: account._id, candidateId },
    });
  }

  if (payload.fullName !== undefined) {
    const nextName = payload.fullName.trim();
    account.fullName = nextName;
    if (nextName) {
      await Promise.all([
        Model.VisitModel.updateMany(
          { caregiverAccountId: account._id },
          { $set: { caregiverName: nextName } },
        ),
        Model.VisitScheduleModel.updateMany(
          { caregiverAccountId: account._id },
          { $set: { caregiverName: nextName } },
        ),
      ]);
    }
  }
  if (payload.email !== undefined) account.email = payload.email.toLowerCase().trim();
  if (payload.userId !== undefined) account.userId = payload.userId.toLowerCase().trim();
  if (payload.phone !== undefined) account.phone = payload.phone;
  if (payload.employeeId !== undefined) account.employeeId = payload.employeeId;
  if (payload.dateOfBirth !== undefined) account.dateOfBirth = payload.dateOfBirth;
  if (payload.status !== undefined) account.status = payload.status;
  if (payload.regularWeeklyHours !== undefined) {
    const raw = Number(payload.regularWeeklyHours);
    if (!Number.isFinite(raw) || raw <= 0) {
      const error = new Error('Regular weekly hours must be greater than 0');
      error.statusCode = 400;
      throw error;
    }
    account.regularWeeklyHours = normalizeRegularWeeklyHours(raw);
  } else if (account.regularWeeklyHours == null) {
    account.regularWeeklyHours = DEFAULT_REGULAR_WEEKLY_HOURS;
  }
  if (payload.hourlyPayRate !== undefined) {
    const raw = Number(payload.hourlyPayRate);
    if (!Number.isFinite(raw) || raw < 0) {
      const error = new Error('Hourly pay rate cannot be negative');
      error.statusCode = 400;
      throw error;
    }
    account.hourlyPayRate = normalizeMoneyRate(raw);
  }
  if (payload.overtimeExtraPerHour !== undefined) {
    const raw = Number(payload.overtimeExtraPerHour);
    if (!Number.isFinite(raw) || raw < 0) {
      const error = new Error('Overtime extra per hour cannot be negative');
      error.statusCode = 400;
      throw error;
    }
    account.overtimeExtraPerHour = normalizeMoneyRate(raw);
  }

  const nextPicPath = resolveProfilePicPath(payload.profilePic, 'caregivers');
  if (nextPicPath !== null) {
    account.profilePicPath = nextPicPath;
    const candidateId = account.candidateId;
    if (candidateId) {
      await Model.CandidateModel.updateOne(
        { _id: candidateId },
        { $set: { profilePicPath: nextPicPath } },
      );
    }
  }

  await account.save();
  const client = await formatCaregiver(account, agencyId);
  return attachWeekHours(client, account, agencyId);
};

const updateStatus = async (req, id, status) => {
  const agencyId = getAgencyId(req);
  const account = await Model.AgencyAccountModel.findOne({ _id: id, agencyId, role: 'CAREGIVER' });
  if (!account) throw new Error(constants.MESSAGE.CAREGIVER.NOT_FOUND);

  account.status = status;
  if (status === 'Inactive') {
    account.jti = functions.generateRandomStringAndNumbers(20);
  }
  await account.save();
  return formatCaregiver(account, agencyId);
};

const sendEmail = async (req, id, payload) => {
  const agencyId = getAgencyId(req);
  const account = await Model.AgencyAccountModel.findOne({ _id: id, agencyId, role: 'CAREGIVER' });
  if (!account) throw new Error(constants.MESSAGE.CAREGIVER.NOT_FOUND);
  if (!account.email) throw new Error(constants.MESSAGE.CAREGIVER.EMAIL_MISSING);

  const agency = await Model.AgencyModel.findById(agencyId).select('name');
  const sender = getAgencyAccount(req);

  await sendCandidateCustomEmail({
    to: account.email,
    candidateName: account.fullName || 'Caregiver',
    agencyName: agency?.name,
    subject: payload.subject,
    message: payload.message,
    senderName: sender?.fullName || sender?.name || '',
  });

  NotificationService.emit(async () => {
    await NotificationService.notifyAccount(account._id, {
      type: NotificationService.TYPES.MESSAGE_RECEIVED,
      category: 'message',
      title: payload.subject || 'New message',
      body: String(payload.message || '').slice(0, 240),
      tone: 'info',
      actionUrl: '/caregiver/dashboard',
      entityType: 'AgencyAccount',
      entityId: account._id,
      metadata: { subject: payload.subject, senderName: sender?.fullName || sender?.name || '' },
    });
  });

  return {
    id: String(account._id),
    email: account.email,
    subject: payload.subject,
  };
};

module.exports = {
  getStats,
  getAll,
  getById,
  setPassword,
  update,
  updateStatus,
  sendEmail,
  resolveJobContext,
};
