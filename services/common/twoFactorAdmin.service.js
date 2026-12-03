const Model = require('../../models');
const constants = require('../../common/constants');
const AdminAuthService = require('../admin/adminAuth.service');

const actorFromReq = (req) => {
  if (req.super_admin) {
    return {
      type: 'admin',
      id: req.super_admin._id || req.super_admin.id,
      email: req.super_admin.email || '',
      name: req.super_admin.name || '',
    };
  }
  const account = req.agency_owner || req.hr;
  if (account) {
    return {
      type: 'agency',
      id: account._id || account.id,
      email: account.email || '',
      name: account.fullName || account.name || '',
    };
  }
  return { type: '', id: null, email: '', name: '' };
};

const resetAdminTeamTwoFactor = async (req) => {
  const admin = await Model.AdminModel.findById(req.params.id);
  if (!admin) throw new Error(constants.MESSAGE.USER.NOT_FOUND);
  return AdminAuthService.resetTwoFactorForAccount({
    kind: 'admin',
    doc: admin,
    actor: actorFromReq(req),
    detail: 'Two-factor authentication reset by super admin (team)',
  });
};

const resetPlatformUserTwoFactor = async (req) => {
  const account = await Model.AgencyAccountModel.findById(req.params.id).populate('agencyId');
  if (!account) throw new Error(constants.MESSAGE.USER.NOT_FOUND);
  return AdminAuthService.resetTwoFactorForAccount({
    kind: 'agency',
    doc: account,
    actor: actorFromReq(req),
    detail: 'Two-factor authentication reset by super admin (users)',
  });
};

const resetAgencyAccountTwoFactor = async (req, { roles } = {}) => {
  const agencyId = req.agency_owner?.agencyId || req.hr?.agencyId;
  if (!agencyId) throw new Error(constants.MESSAGE.AGENCY.NOT_FOUND);

  const account = await Model.AgencyAccountModel.findOne({
    _id: req.params.id,
    agencyId,
  });
  if (!account) throw new Error(constants.MESSAGE.USER.NOT_FOUND);

  const allowedRoles = roles || ['CAREGIVER', 'HR', 'CLIENT', 'AGENCY_OWNER'];
  if (!allowedRoles.includes(account.role)) {
    throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
  }

  // Agency owner only can reset another agency owner / HR; HR can reset caregiver/client.
  if (req.hr && !['CAREGIVER', 'CLIENT'].includes(account.role)) {
    throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);
  }

  return AdminAuthService.resetTwoFactorForAccount({
    kind: 'agency',
    doc: account,
    actor: actorFromReq(req),
    detail: `Two-factor authentication reset by agency staff for ${account.role}`,
  });
};

const resetAgencyHrTwoFactor = async (req) => {
  const agencyId = req.agency_owner?.agencyId;
  if (!agencyId) throw new Error(constants.MESSAGE.AUTH.UNAUTHORIZED);

  const member = await Model.HrStaffModel.findOne({ _id: req.params.id, agencyId });
  if (!member?.accountId) throw new Error(constants.MESSAGE.USER.NOT_FOUND);

  const account = await Model.AgencyAccountModel.findOne({
    _id: member.accountId,
    agencyId,
    role: 'HR',
  });
  if (!account) throw new Error(constants.MESSAGE.USER.NOT_FOUND);

  return AdminAuthService.resetTwoFactorForAccount({
    kind: 'agency',
    doc: account,
    actor: actorFromReq(req),
    detail: 'Two-factor authentication reset by agency owner (HR staff)',
  });
};

const resetAgencyClientTwoFactor = async (req) => {
  const agencyId = req.agency_owner?.agencyId || req.hr?.agencyId;
  if (!agencyId) throw new Error(constants.MESSAGE.AGENCY.NOT_FOUND);

  const client = await Model.ClientModel.findOne({ _id: req.params.id, agencyId });
  if (!client) throw new Error(constants.MESSAGE.USER.NOT_FOUND);

  const account = await Model.AgencyAccountModel.findOne({
    agencyId,
    clientId: client._id,
    role: 'CLIENT',
  });
  if (!account) throw new Error('This client does not have portal login / 2FA enabled');

  return AdminAuthService.resetTwoFactorForAccount({
    kind: 'agency',
    doc: account,
    actor: actorFromReq(req),
    detail: 'Two-factor authentication reset by agency staff (client)',
  });
};

module.exports = {
  resetAdminTeamTwoFactor,
  resetPlatformUserTwoFactor,
  resetAgencyAccountTwoFactor,
  resetAgencyHrTwoFactor,
  resetAgencyClientTwoFactor,
};
