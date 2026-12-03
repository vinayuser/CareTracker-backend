const Validation = require('../../validation/index');
const constants = require('../../common/constants');
const PlatformSecuritySettingsService = require('../../services/common/platformSecuritySettings.service');

/** Any authenticated role can read the active idle-logout policy. */
module.exports.get = async (req, res, next) => {
  try {
    const data = await PlatformSecuritySettingsService.getSettings();
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

/** Super admin only — toggle / configure HIPAA idle auto-logout. */
module.exports.update = async (req, res, next) => {
  try {
    if (Validation.PlatformSecuritySettings?.update) {
      await Validation.PlatformSecuritySettings.update.validateAsync(req.body || {});
    }
    const adminId = req.super_admin?._id || req.super_admin?.id || null;
    const data = await PlatformSecuritySettingsService.updateSettings(req.body || {}, adminId);
    return res.success(constants.MESSAGE.PLATFORM_SECURITY.UPDATED, data);
  } catch (error) {
    next(error);
  }
};
