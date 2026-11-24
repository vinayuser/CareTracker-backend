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
const { sendPasswordResetEmail } = require('../common/mail.service');

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

const createResetToken = () => crypto.randomBytes(32).toString('hex');

const formatAdminUser = (admin) => ({
  id: String(admin._id || admin.id),
  name: admin.name,
  email: admin.email,
  role: admin.role || 'SUPER_ADMIN',
  status: admin.status || 'Active',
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

const login = async (req) => {
  const loginId = String(req.body.email || '').trim().toLowerCase();
  if (!loginId) throw new Error(constants.MESSAGE.AUTH.INVALID_CREDENTIALS);

  const admin = await Model.AdminModel.findOne({ email: loginId });
  if (admin) {
    if (admin.status === 'Inactive') throw new Error('Account is inactive');
    await admin.authenticate(req.body.password);
    // Reuse jti so existing device sessions stay valid (multi-device login).
    await ensureSessionJti(admin);

    const token = Auth.getToken({ _id: admin._id, jti: admin.jti, type: 'admin' });

    return {
      token,
      user: formatAdminUser(admin),
    };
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
  // Reuse jti so existing device sessions stay valid (multi-device login).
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

  const user = await formatAgencyUser(account);
  user.isFirstLogin = isFirstLogin;

  return {
    token: issueAgencyToken(account),
    user,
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
  getMe,
  checkLoginIdAvailability,
  updateProfile,
  changePassword,
  forgotPassword,
  resetPassword,
};
