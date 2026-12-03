const Model = require('../../models');
const PlatformSecuritySettingsService = require('./platformSecuritySettings.service');

const GRACE_SECONDS = 30;

const IDLE_SKIP_TOUCH_SUFFIXES = [
  '/security/session-policy',
  '/notifications/unread-count',
  '/auth/session/status',
  '/auth/session/keepalive',
  '/auth/session/touch',
];

const isWebClient = (req) => {
  const client = String(req.headers['x-client'] || '').trim().toLowerCase();
  if (client === 'web') return true;
  if (client === 'android' || client === 'ios' || client === 'mobile' || client === 'app') return false;
  return Boolean(String(req.headers['x-frontend-url'] || '').trim());
};

const sessionKeyFor = (accountType, accountId, jti) => `${accountType}:${accountId}:${jti}`;

const getPolicy = async () => {
  const settings = await PlatformSecuritySettingsService.getSettings();
  return {
    ...settings,
    graceSeconds: GRACE_SECONDS,
    enforcedOnApis: true,
  };
};

const touchSession = async (accountType, accountId, jti, at = new Date()) => {
  if (!accountId || !jti) return null;
  const sessionKey = sessionKeyFor(accountType, accountId, jti);
  return Model.WebSessionModel.findOneAndUpdate(
    { sessionKey },
    {
      $set: {
        sessionKey,
        accountType,
        accountId,
        jti: String(jti),
        lastActivityAt: at,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
};

const getSession = async (accountType, accountId, jti) => {
  if (!accountId || !jti) return null;
  return Model.WebSessionModel.findOne({ sessionKey: sessionKeyFor(accountType, accountId, jti) });
};

const ensureSession = async (accountType, accountId, jti) => {
  const existing = await getSession(accountType, accountId, jti);
  if (existing) return existing;
  return touchSession(accountType, accountId, jti);
};

const shouldSkipTouch = (req) => {
  const path = String(req.originalUrl || req.url || '').split('?')[0];
  return IDLE_SKIP_TOUCH_SUFFIXES.some((suffix) => path.endsWith(suffix));
};

/**
 * Enforce HIPAA idle rules for website requests only.
 * Returns { ok, code, message, policy, session } or throws via status object.
 */
const enforceWebIdle = async (req, { accountType, accountId, jti }) => {
  if (!isWebClient(req)) {
    return { ok: true, skipped: true };
  }

  const policy = await getPolicy();
  if (!policy.hipaaAutoLogoutEnabled) {
    return { ok: true, skipped: true, policy };
  }

  const idleLimitMs = Math.max(60_000, Number(policy.idleTimeoutMinutes || 15) * 60_000);
  const graceMs = GRACE_SECONDS * 1000;
  const session = await ensureSession(accountType, accountId, jti);
  const last = session?.lastActivityAt ? new Date(session.lastActivityAt).getTime() : Date.now();
  const idleMs = Date.now() - last;

  if (idleMs > idleLimitMs + graceMs) {
    return {
      ok: false,
      code: 'SESSION_IDLE_EXPIRED',
      message: 'Your session timed out due to inactivity. Please sign in again.',
      policy,
      session,
    };
  }

  const inGrace = idleMs > idleLimitMs;
  if (!inGrace && !shouldSkipTouch(req)) {
    await touchSession(accountType, accountId, jti);
  }

  return {
    ok: true,
    inGrace,
    policy,
    session,
    idleMs,
    idleLimitMs,
    graceMs,
  };
};

module.exports = {
  GRACE_SECONDS,
  isWebClient,
  getPolicy,
  touchSession,
  getSession,
  ensureSession,
  enforceWebIdle,
  shouldSkipTouch,
};
