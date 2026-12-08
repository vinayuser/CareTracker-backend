const crypto = require('crypto');
const Model = require('../../models/index');
const constants = require('../../common/constants');
const functions = require('../../common/functions');
const Auth = require('../../common/authenticate');
const {
  sanitizeModuleAccess: sanitizeAdminModuleAccess,
  DEFAULT_ADMIN_MODULES,
  isSuperAdminRole,
} = require('../../common/adminModules');
const {
  sanitizeModuleAccess: sanitizeHrModuleAccess,
  DEFAULT_HR_MODULES,
} = require('../../common/agencyModules');
const { buildUploadUrl } = require('../../common/candidateHelpers');
const { recordCaregiverActivity } = require('../../common/caregiverActivity');
const { resolveProfilePicPath } = require('../../common/profilePicUpload');
const { isAgencyLoginBlocked } = require('../../common/agencyVisibility');
const {
  assertEmailGloballyAvailable,
  assertLoginIdentifiersAvailable,
  assertUserIdAvailable,
} = require('../../common/emailAvailability');
const { sendPasswordResetEmail, sendTwoFactorRecoveryEmail } = require('../common/mail.service');
const {
  encryptTotpSecret,
  decryptTotpSecret,
  generateTotpSecret,
  buildTotpUri,
  verifyTotpCode,
  generateTotpQrDataUrl,
  generateBackupCodes,
  toStoredBackupCodes,
  consumeBackupCode,
  remainingBackupCodeCount,
  clearTwoFactorFields,
} = require('../../common/totp');
const WebSessionService = require('../common/webSession.service');
const { recordSecurityAudit } = require('../../common/securityAudit');
const { getFrontendUrl } = require('../../common/functions');

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const usedTwoFactorChallenges = new Set();

const createResetToken = () => crypto.randomBytes(32).toString('hex');

const formatAdminUser = (admin) => ({
  id: String(admin._id || admin.id),
  name: admin.name,
  email: admin.email,
  role: admin.role || 'SUPER_ADMIN',
  status: admin.status || 'Active',
  twoFactorEnabled: Boolean(admin.twoFactorEnabled),
  moduleAccess: isSuperAdminRole(admin.role)
    ? []
    : (admin.moduleAccess?.length
      ? sanitizeAdminModuleAccess(admin.moduleAccess)
      : [...DEFAULT_ADMIN_MODULES]),
});

const splitName = (fullName = '') => {
  const parts = String(fullName).trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] || '',
    lastName: parts.slice(1).join(' ') || '',
  };
};

const formatAgencyUser = async (account) => {
  const role = account.role || 'AGENCY_OWNER';
  const user = {
    id: String(account._id),
    name: account.fullName,
    email: account.email,
    role,
    agencyName: account.agencyId?.name || '',
    agencyLogo: account.agencyId?.logoPath ? buildUploadUrl(account.agencyId.logoPath) : '',
    agencyEmail: account.agencyId?.email || '',
    agencyPhone: account.agencyId?.phone || '',
    agencyFax: account.agencyId?.fax || '',
    agencyWebsite: account.agencyId?.website || '',
    agencyAddress: account.agencyId?.address || '',
    agencyCity: account.agencyId?.city || '',
    agencyState: account.agencyId?.state || '',
    agencyId: account.agencyId?._id ? String(account.agencyId._id) : '',
    userId: account.userId || '',
    phone: account.phone || '',
    dateOfBirth: account.dateOfBirth || '',
    employeeId: account.employeeId || '',
    status: account.status || 'Active',
    twoFactorEnabled: Boolean(account.twoFactorEnabled),
    lmsEnabled: Boolean(account.agencyId?.lmsEnabled),
    jobTitle: '',
    department: '',
    profilePic: account.profilePicPath ? buildUploadUrl(account.profilePicPath) : '',
  };

  if (role === 'CAREGIVER' && !user.profilePic && account.candidateId) {
    const candidate = await Model.CandidateModel
      .findById(account.candidateId._id || account.candidateId)
      .select('profilePicPath');
    if (candidate?.profilePicPath) user.profilePic = buildUploadUrl(candidate.profilePicPath);
  }

  if (role === 'HR') {
    const hrStaff = await Model.HrStaffModel.findOne({ accountId: account._id });
    const moduleAccess = hrStaff?.moduleAccess?.length
      ? sanitizeHrModuleAccess(hrStaff.moduleAccess)
      : account.moduleAccess?.length
        ? sanitizeHrModuleAccess(account.moduleAccess)
        : [...DEFAULT_HR_MODULES];
    user.moduleAccess = moduleAccess;
    if (hrStaff) {
      user.phone = hrStaff.phone || user.phone;
      user.dateOfBirth = hrStaff.dateOfBirth || user.dateOfBirth;
      user.employeeId = hrStaff.employeeId || user.employeeId;
      user.jobTitle = hrStaff.jobTitle || '';
      user.department = hrStaff.department || '';
      if (hrStaff.firstName || hrStaff.lastName) {
        user.name = `${hrStaff.firstName || ''} ${hrStaff.lastName || ''}`.trim() || user.name;
      }
    }
  }

  if (role === 'CLIENT') {
    user.clientId = account.clientId ? String(account.clientId) : '';
    if (account.clientId) {
      const client = await Model.ClientModel.findById(account.clientId).select(
        'firstName lastName preferredName clientCode status phone dateOfBirth',
      );
      if (client) {
        const display = `${client.firstName || ''} ${client.lastName || ''}`.trim();
        if (display) user.name = display;
        user.preferredName = client.preferredName || '';
        user.clientCode = client.clientCode || '';
        user.clientStatus = client.status || '';
        if (client.phone) user.phone = client.phone;
        if (client.dateOfBirth) user.dateOfBirth = client.dateOfBirth;
      }
    }
  }

  return user;
};

const issueAgencyToken = (account) => Auth.getToken({
  _id: account._id,
  jti: account.jti,
  type: 'agency',
  role: account.role || 'AGENCY_OWNER',
});

const ensureSessionJti = async (doc) => {
  if (doc.jti) return doc.jti;
  doc.jti = functions.generateRandomStringAndNumbers(20);
  await doc.save();
  return doc.jti;
};

const issueTwoFactorChallenge = (doc, accountType) => {
  const challengeId = functions.generateRandomStringAndNumbers(24);
  return {
    requiresTwoFactor: true,
    twoFactorToken: Auth.getTwoFactorPendingToken({
      _id: doc._id,
      accountType,
      challengeId,
    }),
  };
};

const completeAdminLogin = async (admin, req = null) => {
  await ensureSessionJti(admin);
  if (!req || WebSessionService.isWebClient(req)) {
    await WebSessionService.touchSession('admin', admin._id, admin.jti);
  }
  return {
    token: Auth.getToken({ _id: admin._id, jti: admin.jti, type: 'admin' }),
    user: formatAdminUser(admin),
  };
};

const completeAgencyLogin = async (account, req = null) => {
  await ensureSessionJti(account);

  const isFirstLogin = !account.lastLoginAt;
  account.lastLoginAt = new Date();
  await account.save();

  if (account.role === 'CAREGIVER') {
    const agency = account.agencyId;
    recordCaregiverActivity({
      agencyId: agency?._id || agency,
      agencyName: agency?.name || '',
      caregiverAccountId: account._id,
      caregiverName: account.fullName || '',
      activityType: 'Session',
      action: 'session.sign_in',
      activity: 'Sign in',
      related: 'Platform session',
      detail: 'Successful login',
      status: 'Success',
    });
  }

  if (!req || WebSessionService.isWebClient(req)) {
    await WebSessionService.touchSession('agency', account._id, account.jti);
  }

  const user = await formatAgencyUser(account);
  user.isFirstLogin = isFirstLogin;

  return {
    token: issueAgencyToken(account),
    user,
  };
};

const login = async (req) => {
  const loginId = String(req.body.email || '').trim().toLowerCase();
  if (!loginId) throw new Error(constants.MESSAGE.AUTH.INVALID_CREDENTIALS);

  const admin = await Model.AdminModel.findOne({ email: loginId });
  if (admin) {
    if (admin.status === 'Inactive') throw new Error('Account is inactive');
    await admin.authenticate(req.body.password);
    if (admin.twoFactorEnabled && admin.totpSecret) {
      return issueTwoFactorChallenge(admin, 'admin');
    }
    return completeAdminLogin(admin, req);
  }

  const account = await Model.AgencyAccountModel.findOne({
    $or: [{ email: loginId }, { userId: loginId }],
  }).populate('agencyId');

  if (!account) throw new Error(constants.MESSAGE.AUTH.INVALID_CREDENTIALS);
  if (account.status === 'Inactive') throw new Error('Account is inactive');
  if (isAgencyLoginBlocked(account.agencyId)) {
    throw new Error(constants.MESSAGE.AGENCY.LOGIN_BLOCKED);
  }

  try {
    await account.authenticate(req.body.password);
  } catch {
    throw new Error(constants.MESSAGE.AUTH.INVALID_CREDENTIALS);
  }

  if (account.twoFactorEnabled && account.totpSecret) {
    return issueTwoFactorChallenge(account, 'agency');
  }

  return completeAgencyLogin(account, req);
};

const verifyTwoFactorLoginFactor = async (doc, { code, backupCode }) => {
  const totp = String(code || '').trim();
  const backup = String(backupCode || '').trim();

  if (totp) {
    const secret = decryptTotpSecret(doc.totpSecret);
    if (!(await verifyTotpCode(secret, totp))) {
      throw new Error('Invalid authenticator code');
    }
    return { method: 'totp' };
  }

  if (backup) {
    if (!consumeBackupCode(doc, backup)) {
      throw new Error('Invalid or already used backup code');
    }
    await doc.save();
    return { method: 'backup_code' };
  }

  throw new Error('Authenticator code or backup code is required');
};

const loginWithTwoFactor = async (req) => {
  const twoFactorToken = String(req.body.twoFactorToken || '').trim();
  const code = String(req.body.code || '').trim();
  const backupCode = String(req.body.backupCode || '').trim();
  if (!twoFactorToken || (!code && !backupCode)) {
    throw new Error('Authenticator code or backup code is required');
  }

  let decoded;
  try {
    decoded = Auth.verifyToken(twoFactorToken);
  } catch {
    throw new Error('Two-factor session expired. Please sign in again.');
  }

  if (decoded?.purpose !== '2fa' || decoded?.type !== '2fa_pending' || !decoded?._id) {
    throw new Error('Invalid two-factor session');
  }

  const challengeId = String(decoded.challengeId || '');
  if (challengeId && usedTwoFactorChallenges.has(challengeId)) {
    throw new Error('This verification code was already used. Please sign in again.');
  }

  const accountType = decoded.accountType === 'admin' ? 'admin' : 'agency';
  if (accountType === 'admin') {
    const admin = await Model.AdminModel.findById(decoded._id);
    if (!admin || admin.status === 'Inactive' || !admin.twoFactorEnabled || !admin.totpSecret) {
      throw new Error(constants.MESSAGE.AUTH.INVALID_CREDENTIALS);
    }
    const verified = await verifyTwoFactorLoginFactor(admin, { code, backupCode });
    if (challengeId) usedTwoFactorChallenges.add(challengeId);
    if (verified.method === 'backup_code') {
      await recordSecurityAudit({
        action: '2fa.backup_used',
        actorType: 'admin',
        actorId: admin._id,
        actorEmail: admin.email,
        actorName: admin.name,
        targetType: 'admin',
        targetId: admin._id,
        targetEmail: admin.email,
        targetName: admin.name,
        detail: 'Signed in with a one-time backup code',
      });
    }
    return completeAdminLogin(admin, req);
  }

  const account = await Model.AgencyAccountModel.findById(decoded._id).populate('agencyId');
  if (!account || account.status === 'Inactive' || !account.twoFactorEnabled || !account.totpSecret) {
    throw new Error(constants.MESSAGE.AUTH.INVALID_CREDENTIALS);
  }
  if (isAgencyLoginBlocked(account.agencyId)) {
    throw new Error(constants.MESSAGE.AGENCY.LOGIN_BLOCKED);
  }
  const verified = await verifyTwoFactorLoginFactor(account, { code, backupCode });
  if (challengeId) usedTwoFactorChallenges.add(challengeId);
  if (verified.method === 'backup_code') {
    await recordSecurityAudit({
      action: '2fa.backup_used',
      actorType: 'agency',
      actorId: account._id,
      actorEmail: account.email,
      actorName: account.fullName,
      targetType: 'agency',
      targetId: account._id,
      targetEmail: account.email,
      targetName: account.fullName,
      agencyId: account.agencyId?._id || account.agencyId || null,
      detail: 'Signed in with a one-time backup code',
    });
  }
  return completeAgencyLogin(account, req);
};

/** Website activity ping — updates server idle clock without rotating the JWT. */
const touchSessionActivity = async (req) => {
  if (!WebSessionService.isWebClient(req)) {
    return { ok: true, skipped: true };
  }
  const policy = await WebSessionService.getPolicy();
  if (!policy.hipaaAutoLogoutEnabled) {
    return { ok: true, skipped: true, ...policy };
  }

  const { kind, doc } = await resolveAuthedAccountDoc(req);
  await ensureSessionJti(doc);
  const accountType = kind === 'admin' ? 'admin' : 'agency';
  const existing = await WebSessionService.ensureSession(accountType, doc._id, doc.jti);
  const last = existing?.lastActivityAt ? new Date(existing.lastActivityAt).getTime() : Date.now();
  const idleLimitMs = Math.max(60_000, Number(policy.idleTimeoutMinutes || 15) * 60_000);
  const graceMs = Number(policy.graceSeconds || 30) * 1000;
  const idleMs = Date.now() - last;

  // During the keep-alive grace window only /keepalive may extend the session.
  if (idleMs > idleLimitMs) {
    return {
      ok: true,
      touched: false,
      inGrace: idleMs <= idleLimitMs + graceMs,
      hipaaAutoLogoutEnabled: true,
      idleTimeoutMinutes: policy.idleTimeoutMinutes,
      graceSeconds: policy.graceSeconds,
      lastActivityAt: new Date(last).toISOString(),
    };
  }

  const session = await WebSessionService.touchSession(accountType, doc._id, doc.jti);
  return {
    ok: true,
    touched: true,
    inGrace: false,
    hipaaAutoLogoutEnabled: true,
    idleTimeoutMinutes: policy.idleTimeoutMinutes,
    graceSeconds: policy.graceSeconds,
    lastActivityAt: session?.lastActivityAt?.toISOString?.() || new Date().toISOString(),
  };
};

/** Website keep-alive: touch idle clock and issue a fresh JWT. */
const keepAliveSession = async (req) => {
  if (!WebSessionService.isWebClient(req)) {
    throw new Error('Session keep-alive is only available for the website');
  }

  const policy = await WebSessionService.getPolicy();
  const { kind, doc } = await resolveAuthedAccountDoc(req);
  await ensureSessionJti(doc);

  const accountType = kind === 'admin' ? 'admin' : 'agency';
  await WebSessionService.touchSession(accountType, doc._id, doc.jti);

  const token = kind === 'admin'
    ? Auth.getToken({ _id: doc._id, jti: doc.jti, type: 'admin' })
    : issueAgencyToken(doc);

  const user = kind === 'admin'
    ? formatAdminUser(doc)
    : await formatAgencyUser(doc);

  return {
    token,
    user,
    session: {
      hipaaAutoLogoutEnabled: Boolean(policy.hipaaAutoLogoutEnabled),
      idleTimeoutMinutes: policy.idleTimeoutMinutes,
      graceSeconds: policy.graceSeconds,
      lastActivityAt: new Date().toISOString(),
      appliesTo: 'web',
    },
  };
};

const getSessionStatus = async (req) => {
  const policy = await WebSessionService.getPolicy();
  if (!WebSessionService.isWebClient(req) || !policy.hipaaAutoLogoutEnabled) {
    return {
      ...policy,
      active: true,
      inGrace: false,
      remainingIdleMs: null,
      remainingGraceMs: null,
    };
  }

  const { kind, doc } = await resolveAuthedAccountDoc(req);
  await ensureSessionJti(doc);
  const accountType = kind === 'admin' ? 'admin' : 'agency';
  const session = await WebSessionService.ensureSession(accountType, doc._id, doc.jti);
  const last = session?.lastActivityAt ? new Date(session.lastActivityAt).getTime() : Date.now();
  const idleLimitMs = Math.max(60_000, Number(policy.idleTimeoutMinutes || 15) * 60_000);
  const graceMs = Number(policy.graceSeconds || 30) * 1000;
  const idleMs = Date.now() - last;
  const inGrace = idleMs > idleLimitMs && idleMs <= idleLimitMs + graceMs;
  const expired = idleMs > idleLimitMs + graceMs;

  return {
    ...policy,
    active: !expired,
    inGrace,
    lastActivityAt: new Date(last).toISOString(),
    remainingIdleMs: Math.max(0, idleLimitMs - idleMs),
    remainingGraceMs: inGrace ? Math.max(0, idleLimitMs + graceMs - idleMs) : (expired ? 0 : graceMs),
  };
};

const resolveAuthedAccountDoc = async (req) => {
  if (req.super_admin) {
    const admin = await Model.AdminModel.findById(req.super_admin._id || req.super_admin.id);
    if (!admin) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
    return { kind: 'admin', doc: admin };
  }
  const accountPayload = req.agency_owner || req.hr || req.caregiver || req.client;
  if (!accountPayload) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
  // Populate agency so keep-alive / session user payloads keep flags like lmsEnabled.
  const account = await Model.AgencyAccountModel
    .findById(accountPayload._id || accountPayload.id)
    .populate('agencyId');
  if (!account || account.status === 'Inactive') {
    throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
  }
  return { kind: 'agency', doc: account };
};

const setupTwoFactor = async (req) => {
  const { doc } = await resolveAuthedAccountDoc(req);
  if (doc.twoFactorEnabled) {
    throw new Error('Two-factor authentication is already enabled');
  }

  const secret = generateTotpSecret();
  const label = doc.email || doc.userId || 'user';
  const otpauthUrl = buildTotpUri(label, secret);
  const qrCodeDataUrl = await generateTotpQrDataUrl(otpauthUrl);

  doc.totpSecret = encryptTotpSecret(secret);
  doc.twoFactorEnabled = false;
  doc.twoFactorConfirmedAt = null;
  await doc.save();

  return {
    secret,
    otpauthUrl,
    qrCodeDataUrl,
  };
};

const verifyTwoFactorSetup = async (req) => {
  const { kind, doc } = await resolveAuthedAccountDoc(req);
  if (!doc.totpSecret) {
    throw new Error('Start two-factor setup first');
  }
  const secret = decryptTotpSecret(doc.totpSecret);
  if (!(await verifyTotpCode(secret, req.body.code))) {
    throw new Error('Invalid authenticator code');
  }

  const backupCodes = generateBackupCodes(10);
  doc.twoFactorEnabled = true;
  doc.twoFactorConfirmedAt = new Date();
  doc.twoFactorBackupCodes = toStoredBackupCodes(backupCodes);
  doc.twoFactorResetToken = '';
  doc.twoFactorResetExpires = null;
  await doc.save();

  await recordSecurityAudit({
    action: '2fa.enabled',
    actorType: kind,
    actorId: doc._id,
    actorEmail: doc.email,
    actorName: doc.name || doc.fullName || '',
    targetType: kind,
    targetId: doc._id,
    targetEmail: doc.email,
    targetName: doc.name || doc.fullName || '',
    agencyId: kind === 'agency' ? (doc.agencyId || null) : null,
    detail: 'Two-factor authentication enabled; backup codes issued',
  });

  return {
    enabled: true,
    backupCodes,
    backupCodesRemaining: backupCodes.length,
  };
};

const disableTwoFactor = async (req) => {
  const { kind, doc } = await resolveAuthedAccountDoc(req);
  if (!doc.twoFactorEnabled) {
    throw new Error('Two-factor authentication is not enabled');
  }

  try {
    await doc.authenticate(req.body.password);
  } catch {
    throw new Error('Password is incorrect');
  }

  const secret = decryptTotpSecret(doc.totpSecret);
  if (!(await verifyTotpCode(secret, req.body.code))) {
    throw new Error('Invalid authenticator code');
  }

  clearTwoFactorFields(doc);
  await doc.save();

  await recordSecurityAudit({
    action: '2fa.disabled',
    actorType: kind,
    actorId: doc._id,
    actorEmail: doc.email,
    actorName: doc.name || doc.fullName || '',
    targetType: kind,
    targetId: doc._id,
    targetEmail: doc.email,
    targetName: doc.name || doc.fullName || '',
    agencyId: kind === 'agency' ? (doc.agencyId || null) : null,
    detail: 'Two-factor authentication disabled by account owner',
  });

  return { enabled: false };
};

const TWO_FACTOR_RESET_TTL_MS = 60 * 60 * 1000;

const resolvePendingTwoFactorAccount = async (twoFactorToken) => {
  let decoded;
  try {
    decoded = Auth.verifyToken(String(twoFactorToken || '').trim());
  } catch {
    throw new Error('Two-factor session expired. Please sign in again.');
  }
  if (decoded?.purpose !== '2fa' || decoded?.type !== '2fa_pending' || !decoded?._id) {
    throw new Error('Invalid two-factor session');
  }
  if (decoded.accountType === 'admin') {
    const admin = await Model.AdminModel.findById(decoded._id);
    if (!admin || admin.status === 'Inactive' || !admin.twoFactorEnabled) {
      throw new Error(constants.MESSAGE.AUTH.INVALID_CREDENTIALS);
    }
    return { kind: 'admin', doc: admin };
  }
  const account = await Model.AgencyAccountModel.findById(decoded._id).populate('agencyId');
  if (!account || account.status === 'Inactive' || !account.twoFactorEnabled) {
    throw new Error(constants.MESSAGE.AUTH.INVALID_CREDENTIALS);
  }
  if (isAgencyLoginBlocked(account.agencyId)) {
    throw new Error(constants.MESSAGE.AGENCY.LOGIN_BLOCKED);
  }
  return { kind: 'agency', doc: account };
};

/** After password login challenge — email a time-limited 2FA reset link. */
const requestTwoFactorEmailRecovery = async (req) => {
  const twoFactorToken = String(req.body.twoFactorToken || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  let kind;
  let doc;

  if (twoFactorToken) {
    ({ kind, doc } = await resolvePendingTwoFactorAccount(twoFactorToken));
  } else if (email && password) {
    const admin = await Model.AdminModel.findOne({ email });
    if (admin) {
      if (admin.status === 'Inactive' || !admin.twoFactorEnabled) {
        return { sent: true };
      }
      try {
        await admin.authenticate(password);
      } catch {
        return { sent: true };
      }
      kind = 'admin';
      doc = admin;
    } else {
      const account = await Model.AgencyAccountModel.findOne({
        $or: [{ email }, { userId: email }],
      }).populate('agencyId');
      if (!account || account.status === 'Inactive' || !account.twoFactorEnabled) {
        return { sent: true };
      }
      if (isAgencyLoginBlocked(account.agencyId)) {
        return { sent: true };
      }
      try {
        await account.authenticate(password);
      } catch {
        return { sent: true };
      }
      kind = 'agency';
      doc = account;
    }
  } else {
    throw new Error('Sign-in session or email and password are required');
  }

  const resetToken = crypto.randomBytes(32).toString('hex');
  doc.twoFactorResetToken = resetToken;
  doc.twoFactorResetExpires = new Date(Date.now() + TWO_FACTOR_RESET_TTL_MS);
  await doc.save();

  const resetUrl = `${getFrontendUrl(req)}/reset-2fa?token=${encodeURIComponent(resetToken)}`;
  try {
    await sendTwoFactorRecoveryEmail({
      to: doc.email,
      name: doc.name || doc.fullName || '',
      resetUrl,
      expiresAt: doc.twoFactorResetExpires,
      req,
    });
  } catch (error) {
    console.error('[2fa-recovery] email failed', error.message);
  }

  await recordSecurityAudit({
    action: '2fa.recovery_email',
    actorType: kind,
    actorId: doc._id,
    actorEmail: doc.email,
    actorName: doc.name || doc.fullName || '',
    targetType: kind,
    targetId: doc._id,
    targetEmail: doc.email,
    targetName: doc.name || doc.fullName || '',
    agencyId: kind === 'agency' ? (doc.agencyId?._id || doc.agencyId || null) : null,
    detail: 'Two-factor recovery email requested',
  });

  return { sent: true };
};

const confirmTwoFactorEmailRecovery = async (req) => {
  const token = String(req.body.token || '').trim();
  if (!token) throw new Error('Recovery token is required');

  const now = new Date();
  let kind = 'admin';
  let doc = await Model.AdminModel.findOne({
    twoFactorResetToken: token,
    twoFactorResetExpires: { $gt: now },
  });
  if (!doc) {
    kind = 'agency';
    doc = await Model.AgencyAccountModel.findOne({
      twoFactorResetToken: token,
      twoFactorResetExpires: { $gt: now },
    });
  }
  if (!doc) {
    throw new Error('This recovery link is invalid or has expired.');
  }

  clearTwoFactorFields(doc);
  await doc.save();

  await recordSecurityAudit({
    action: '2fa.reset',
    actorType: kind,
    actorId: doc._id,
    actorEmail: doc.email,
    actorName: doc.name || doc.fullName || '',
    targetType: kind,
    targetId: doc._id,
    targetEmail: doc.email,
    targetName: doc.name || doc.fullName || '',
    agencyId: kind === 'agency' ? (doc.agencyId || null) : null,
    detail: 'Two-factor authentication cleared via email recovery link',
    meta: { method: 'email_recovery' },
  });

  return { reset: true, message: 'Two-factor authentication has been disabled. You can sign in and set it up again.' };
};

/**
 * Admin / agency-owner assisted reset.
 * actor: { type, id, email, name }
 */
const resetTwoFactorForAccount = async ({ kind, doc, actor, detail }) => {
  if (!doc) throw new Error(constants.MESSAGE.USER.NOT_FOUND);
  if (!doc.twoFactorEnabled && !doc.totpSecret) {
    return { reset: true, alreadyDisabled: true };
  }

  clearTwoFactorFields(doc);
  await doc.save();

  await recordSecurityAudit({
    action: '2fa.reset',
    actorType: actor?.type || '',
    actorId: actor?.id || null,
    actorEmail: actor?.email || '',
    actorName: actor?.name || '',
    targetType: kind,
    targetId: doc._id,
    targetEmail: doc.email || '',
    targetName: doc.name || doc.fullName || '',
    agencyId: kind === 'agency' ? (doc.agencyId?._id || doc.agencyId || null) : null,
    detail: detail || 'Two-factor authentication reset by administrator',
    meta: { method: 'admin_reset' },
  });

  return {
    reset: true,
    alreadyDisabled: false,
    twoFactorEnabled: false,
  };
};

const getTwoFactorStatus = async (req) => {
  const { doc } = await resolveAuthedAccountDoc(req);
  return {
    enabled: Boolean(doc.twoFactorEnabled),
    confirmedAt: doc.twoFactorConfirmedAt || null,
    backupCodesRemaining: remainingBackupCodeCount(doc),
  };
};

/** Resolve current user from authenticate middleware (req.super_admin / agency_owner / hr / caregiver). */
const getMe = async (req) => {
  if (req.super_admin) {
    return formatAdminUser(req.super_admin);
  }

  const account = req.agency_owner || req.hr || req.caregiver || req.client;
  if (!account) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);

  const fresh = await Model.AgencyAccountModel.findById(account._id || account.id).populate('agencyId');
  if (!fresh || fresh.status === 'Inactive') {
    throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
  }

  return formatAgencyUser(fresh);
};

const assertEmailAvailable = async ({ email, excludeAdminId, excludeAccountId }) => {
  await assertEmailGloballyAvailable(email, {
    adminId: excludeAdminId,
    accountId: excludeAccountId,
  });
};

const checkLoginIdAvailability = async (req) => {
  const session = req.agency_owner || req.hr || req.caregiver || req.client;
  if (!session) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);

  const account = await Model.AgencyAccountModel.findById(session._id || session.id);
  if (!account || account.status === 'Inactive') {
    throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
  }

  const userId = String(req.query.userId || '').trim().toLowerCase();
  if (!userId || userId.length < 3) {
    throw new Error('Username must be at least 3 characters');
  }
  if (userId.includes('@')) {
    throw new Error('Username cannot be an email address');
  }

  await assertUserIdAvailable(userId, account._id);

  return { available: true };
};

/** Exclusions so an account's own linked candidate / client / HR profile isn't treated as a clash. */
const ownProfileExclusions = async (account) => {
  const exclude = { accountId: account._id };
  if (account.candidateId) exclude.candidateId = account.candidateId._id || account.candidateId;
  if (account.clientId) exclude.clientId = account.clientId._id || account.clientId;
  if (account.role === 'HR') {
    const hr = await Model.HrStaffModel.findOne({ accountId: account._id }).select('_id');
    if (hr) exclude.hrStaffId = hr._id;
  }
  return exclude;
};

const updateProfile = async (req, payload = {}) => {
  if (req.super_admin) {
    const admin = await Model.AdminModel.findById(req.super_admin._id || req.super_admin.id);
    if (!admin) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);

    if (payload.email !== undefined) {
      await assertEmailAvailable({ email: payload.email, excludeAdminId: admin._id });
      admin.email = String(payload.email).trim().toLowerCase();
    }
    if (payload.name !== undefined) {
      admin.name = String(payload.name).trim();
    }
    await admin.save();
    return { user: formatAdminUser(admin) };
  }

  const session = req.agency_owner || req.hr || req.caregiver || req.client;
  if (!session) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);

  const account = await Model.AgencyAccountModel.findById(session._id || session.id).populate('agencyId');
  if (!account || account.status === 'Inactive') {
    throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
  }

  // Caregivers / clients cannot change email from self-service profile
  if ((account.role === 'CAREGIVER' || account.role === 'CLIENT') && payload.email !== undefined) {
    delete payload.email;
  }

  if (payload.userId !== undefined) {
    const nextUserId = String(payload.userId).trim().toLowerCase();
    if (nextUserId.includes('@')) {
      throw new Error('Username cannot be an email address');
    }
  }

  const currentEmail = String(account.email || '').trim().toLowerCase();
  if (payload.email !== undefined && String(payload.email).trim().toLowerCase() === currentEmail) {
    delete payload.email;
  }
  const currentUserId = String(account.userId || '').trim().toLowerCase();
  if (payload.userId !== undefined && String(payload.userId).trim().toLowerCase() === currentUserId) {
    delete payload.userId;
  }

  if (payload.email !== undefined) {
    await assertLoginIdentifiersAvailable({
      email: payload.email,
      userId: payload.userId !== undefined ? payload.userId : account.userId,
      exclude: await ownProfileExclusions(account),
    });
  } else if (payload.userId !== undefined) {
    await assertUserIdAvailable(payload.userId, account._id);
  }
  if (payload.email !== undefined) {
    account.email = String(payload.email).trim().toLowerCase();
  }
  if (payload.name !== undefined) {
    account.fullName = String(payload.name).trim();
  }
  if (payload.phone !== undefined) {
    account.phone = String(payload.phone || '').trim();
  }
  if (payload.dateOfBirth !== undefined) {
    account.dateOfBirth = String(payload.dateOfBirth || '').trim();
  }
  if (payload.employeeId !== undefined && account.role !== 'CAREGIVER') {
    account.employeeId = String(payload.employeeId || '').trim();
  }
  if (payload.userId !== undefined) {
    account.userId = String(payload.userId).trim().toLowerCase();
  }
  if (account.role === 'CAREGIVER') {
    const nextPicPath = resolveProfilePicPath(payload.profilePic, 'caregivers');
    if (nextPicPath !== null) {
      account.profilePicPath = nextPicPath;
      const candidateId = account.candidateId?._id || account.candidateId;
      if (candidateId) {
        await Model.CandidateModel.updateOne(
          { _id: candidateId },
          { $set: { profilePicPath: nextPicPath } },
        );
      }
    }
  }

  await account.save();

  if (account.role === 'CAREGIVER') {
    const agency = account.agencyId;
    recordCaregiverActivity({
      agencyId: agency?._id || agency,
      agencyName: agency?.name || '',
      caregiverAccountId: account._id,
      caregiverName: account.fullName || '',
      activityType: 'Profile',
      action: 'profile.updated',
      activity: 'Profile updated',
      related: 'Caregiver profile',
      detail: 'Profile details saved',
      status: 'Recorded',
    });
  }

  if (account.role === 'HR') {
    const hrStaff = await Model.HrStaffModel.findOne({ accountId: account._id });
    if (hrStaff) {
      if (payload.name !== undefined) {
        const { firstName, lastName } = splitName(account.fullName);
        hrStaff.firstName = firstName;
        hrStaff.lastName = lastName;
      }
      if (payload.email !== undefined) hrStaff.email = account.email;
      if (payload.phone !== undefined) hrStaff.phone = account.phone;
      if (payload.dateOfBirth !== undefined) hrStaff.dateOfBirth = account.dateOfBirth;
      if (payload.employeeId !== undefined) hrStaff.employeeId = account.employeeId;
      if (payload.userId !== undefined) hrStaff.userId = account.userId;
      if (payload.jobTitle !== undefined) hrStaff.jobTitle = String(payload.jobTitle || '').trim();
      if (payload.department !== undefined) hrStaff.department = String(payload.department || '').trim();
      await hrStaff.save();
    }
  }

  // Keep linked Client record in sync — formatAgencyUser reads name/phone/DOB from ClientModel
  if (account.role === 'CLIENT' && account.clientId) {
    const client = await Model.ClientModel.findById(account.clientId._id || account.clientId);
    if (client) {
      if (payload.name !== undefined) {
        const { firstName, lastName } = splitName(account.fullName);
        client.firstName = firstName || client.firstName;
        // lastName is required on ClientModel — keep previous if name was a single word
        client.lastName = lastName || client.lastName || firstName || 'Client';
      }
      if (payload.phone !== undefined) {
        client.phone = account.phone || '';
      }
      if (payload.dateOfBirth !== undefined) {
        client.dateOfBirth = account.dateOfBirth || '';
      }
      await client.save();
    }
  }

  return { user: await formatAgencyUser(account) };
};

const changePassword = async (req, payload = {}) => {
  const currentPassword = payload.currentPassword;
  const newPassword = payload.newPassword;

  if (req.super_admin) {
    const admin = await Model.AdminModel.findById(req.super_admin._id || req.super_admin.id);
    if (!admin) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
    try {
      await admin.authenticate(currentPassword);
    } catch {
      throw new Error(constants.MESSAGE.AUTH.CURRENT_PASSWORD_INVALID);
    }
    await admin.setPassword(newPassword);
    admin.jti = functions.generateRandomStringAndNumbers(20);
    await admin.save();
    const token = Auth.getToken({ _id: admin._id, jti: admin.jti, type: 'admin' });
    return { user: formatAdminUser(admin), token };
  }

  const session = req.agency_owner || req.hr || req.caregiver || req.client;
  if (!session) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);

  const account = await Model.AgencyAccountModel.findById(session._id || session.id).populate('agencyId');
  if (!account || account.status === 'Inactive') {
    throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
  }

  try {
    await account.authenticate(currentPassword);
  } catch {
    throw new Error(constants.MESSAGE.AUTH.CURRENT_PASSWORD_INVALID);
  }

  await account.setPassword(newPassword);
  account.jti = functions.generateRandomStringAndNumbers(20);
  await account.save();

  return {
    user: await formatAgencyUser(account),
    token: issueAgencyToken(account),
  };
};

const forgotPassword = async (req, payload = {}) => {
  const loginId = String(payload.email || '').trim().toLowerCase();
  if (!loginId) return { sent: false };

  const resetToken = createResetToken();
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);
  const resetUrl = `${functions.getFrontendUrl(req)}/reset-password?token=${encodeURIComponent(resetToken)}`;

  const admin = await Model.AdminModel.findOne({ email: loginId });
  if (admin) {
    admin.passwordResetToken = resetToken;
    admin.passwordResetExpires = expiresAt;
    await admin.save();
    await sendPasswordResetEmail({
      to: admin.email,
      name: admin.name,
      resetUrl,
      expiresAt,
      req,
    });
    return { sent: true };
  }

  const account = await Model.AgencyAccountModel.findOne({
    $or: [{ email: loginId }, { userId: loginId }],
  }).populate('agencyId');

  if (
    account
    && account.status !== 'Inactive'
    && account.email
    && !isAgencyLoginBlocked(account.agencyId)
  ) {
    account.passwordResetToken = resetToken;
    account.passwordResetExpires = expiresAt;
    await account.save();
    await sendPasswordResetEmail({
      to: account.email,
      name: account.fullName,
      resetUrl,
      expiresAt,
      req,
    });
    return { sent: true };
  }

  return { sent: false };
};

const resetPassword = async (payload = {}) => {
  const token = String(payload.token || '').trim();
  const password = payload.password;
  if (!token || !password) throw new Error(constants.MESSAGE.AUTH.RESET_TOKEN_INVALID);

  const now = new Date();
  const admin = await Model.AdminModel.findOne({
    passwordResetToken: token,
    passwordResetExpires: { $gt: now },
  });

  if (admin) {
    await admin.setPassword(password);
    admin.passwordResetToken = '';
    admin.passwordResetExpires = null;
    admin.jti = functions.generateRandomStringAndNumbers(20);
    await admin.save();
    return { role: admin.role || 'SUPER_ADMIN' };
  }

  const account = await Model.AgencyAccountModel.findOne({
    passwordResetToken: token,
    passwordResetExpires: { $gt: now },
  });

  if (!account || account.status === 'Inactive') {
    throw new Error(constants.MESSAGE.AUTH.RESET_TOKEN_INVALID);
  }

  await account.setPassword(password);
  account.passwordResetToken = '';
  account.passwordResetExpires = null;
  account.jti = functions.generateRandomStringAndNumbers(20);
  await account.save();
  return { role: account.role || 'AGENCY_OWNER' };
};

module.exports = {
  login,
  loginWithTwoFactor,
  getMe,
  checkLoginIdAvailability,
  updateProfile,
  changePassword,
  forgotPassword,
  resetPassword,
  getTwoFactorStatus,
  setupTwoFactor,
  verifyTwoFactorSetup,
  disableTwoFactor,
  requestTwoFactorEmailRecovery,
  confirmTwoFactorEmailRecovery,
  resetTwoFactorForAccount,
  touchSessionActivity,
  keepAliveSession,
  getSessionStatus,
};
