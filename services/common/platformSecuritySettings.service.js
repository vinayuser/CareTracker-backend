const Model = require('../../models');

const DEFAULTS = {
  hipaaAutoLogoutEnabled: false,
  idleTimeoutMinutes: 15,
};

const clampMinutes = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULTS.idleTimeoutMinutes;
  return Math.min(240, Math.max(1, Math.round(n)));
};

const GRACE_SECONDS = 30;

const toPublic = (doc) => ({
  hipaaAutoLogoutEnabled: Boolean(doc?.hipaaAutoLogoutEnabled),
  idleTimeoutMinutes: clampMinutes(doc?.idleTimeoutMinutes ?? DEFAULTS.idleTimeoutMinutes),
  /** After idle expires, website shows keep-alive prompt for this many seconds. */
  graceSeconds: GRACE_SECONDS,
  /** Contract for clients: idle logout is website-only; mobile app APIs ignore this. */
  appliesTo: 'web',
  /** Website API requests enforce idle + grace when the feature is enabled. */
  enforcedOnApis: true,
  updatedAt: doc?.updatedAt || null,
});

const getOrCreate = async () => {
  let doc = await Model.PlatformSecuritySettingsModel.findOne({ scope: 'platform' });
  if (!doc) {
    doc = await Model.PlatformSecuritySettingsModel.create({
      scope: 'platform',
      ...DEFAULTS,
    });
  }
  return doc;
};

const getSettings = async () => {
  const doc = await getOrCreate();
  return toPublic(doc);
};

const updateSettings = async (payload = {}, adminId = null) => {
  const doc = await getOrCreate();

  if (typeof payload.hipaaAutoLogoutEnabled === 'boolean') {
    doc.hipaaAutoLogoutEnabled = payload.hipaaAutoLogoutEnabled;
  }
  if (payload.idleTimeoutMinutes !== undefined && payload.idleTimeoutMinutes !== null) {
    doc.idleTimeoutMinutes = clampMinutes(payload.idleTimeoutMinutes);
  }
  if (adminId) {
    doc.updatedBy = adminId;
  }

  await doc.save();
  return toPublic(doc);
};

module.exports = {
  DEFAULTS,
  getSettings,
  updateSettings,
};
