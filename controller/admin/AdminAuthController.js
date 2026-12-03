const Validation = require('../../validation/index');
const constants = require('../../common/constants');
const { AdminAuthService } = require('../../services');

module.exports.login = async (req, res, next) => {
  try {
    await Validation.Auth.login.validateAsync(req.body);
    const data = await AdminAuthService.login(req);
    return res.success(constants.MESSAGE.AUTH.LOGIN_SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.me = async (req, res, next) => {
  try {
    const user = await AdminAuthService.getMe(req);
    return res.success(constants.MESSAGE.SUCCESS, { user });
  } catch (error) {
    next(error);
  }
};

module.exports.checkLoginId = async (req, res, next) => {
  try {
    const data = await AdminAuthService.checkLoginIdAvailability(req);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.updateProfile = async (req, res, next) => {
  try {
    await Validation.Auth.updateProfile.validateAsync(req.body);
    const data = await AdminAuthService.updateProfile(req, req.body);
    return res.success(constants.MESSAGE.AUTH.PROFILE_UPDATED, data);
  } catch (error) {
    next(error);
  }
};

module.exports.changePassword = async (req, res, next) => {
  try {
    await Validation.Auth.changePassword.validateAsync(req.body);
    const data = await AdminAuthService.changePassword(req, req.body);
    return res.success(constants.MESSAGE.AUTH.PASSWORD_UPDATED, data);
  } catch (error) {
    next(error);
  }
};

module.exports.forgotPassword = async (req, res, next) => {
  try {
    await Validation.Auth.forgotPassword.validateAsync(req.body);
    await AdminAuthService.forgotPassword(req, req.body);
    // Always return the same message to avoid account enumeration
    return res.success(constants.MESSAGE.AUTH.FORGOT_PASSWORD_SENT, { ok: true });
  } catch (error) {
    next(error);
  }
};

module.exports.resetPassword = async (req, res, next) => {
  try {
    await Validation.Auth.resetPassword.validateAsync(req.body);
    const data = await AdminAuthService.resetPassword(req.body);
    return res.success(constants.MESSAGE.AUTH.RESET_PASSWORD_SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.loginTwoFactor = async (req, res, next) => {
  try {
    await Validation.Auth.loginTwoFactor.validateAsync(req.body);
    const data = await AdminAuthService.loginWithTwoFactor(req);
    return res.success(constants.MESSAGE.AUTH.LOGIN_SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.twoFactorStatus = async (req, res, next) => {
  try {
    const data = await AdminAuthService.getTwoFactorStatus(req);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.twoFactorSetup = async (req, res, next) => {
  try {
    const data = await AdminAuthService.setupTwoFactor(req);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.twoFactorVerifySetup = async (req, res, next) => {
  try {
    await Validation.Auth.verifyTwoFactorSetup.validateAsync(req.body);
    const data = await AdminAuthService.verifyTwoFactorSetup(req);
    return res.success('Two-factor authentication enabled', data);
  } catch (error) {
    next(error);
  }
};

module.exports.twoFactorDisable = async (req, res, next) => {
  try {
    await Validation.Auth.disableTwoFactor.validateAsync(req.body);
    const data = await AdminAuthService.disableTwoFactor(req);
    return res.success('Two-factor authentication disabled', data);
  } catch (error) {
    next(error);
  }
};

module.exports.sessionStatus = async (req, res, next) => {
  try {
    const data = await AdminAuthService.getSessionStatus(req);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.sessionTouch = async (req, res, next) => {
  try {
    const data = await AdminAuthService.touchSessionActivity(req);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.sessionKeepAlive = async (req, res, next) => {
  try {
    const data = await AdminAuthService.keepAliveSession(req);
    return res.success(constants.MESSAGE.AUTH.SESSION_EXTENDED || 'Session extended', data);
  } catch (error) {
    next(error);
  }
};

module.exports.requestTwoFactorRecovery = async (req, res, next) => {
  try {
    if (Validation.Auth?.requestTwoFactorRecovery) {
      await Validation.Auth.requestTwoFactorRecovery.validateAsync(req.body || {});
    }
    const data = await AdminAuthService.requestTwoFactorEmailRecovery(req);
    return res.success(
      'If an account matches, a two-factor recovery email has been sent.',
      data,
    );
  } catch (error) {
    next(error);
  }
};

module.exports.confirmTwoFactorRecovery = async (req, res, next) => {
  try {
    if (Validation.Auth?.confirmTwoFactorRecovery) {
      await Validation.Auth.confirmTwoFactorRecovery.validateAsync(req.body || {});
    }
    const data = await AdminAuthService.confirmTwoFactorEmailRecovery(req);
    return res.success(data.message || 'Two-factor authentication reset', data);
  } catch (error) {
    next(error);
  }
};
