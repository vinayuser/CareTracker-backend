const Joi = require('joi');
const { strongPasswordSchema } = require('../common/password');

module.exports = {
  login: Joi.object({
    // Accept email or login userId (HR/caregiver may not use an email as userId)
    email: Joi.string().trim().min(1).required(),
    password: Joi.string().required(),
  }),
  updateProfile: Joi.object({
    name: Joi.string().trim().min(1).max(120).optional(),
    email: Joi.string().trim().email().optional(),
    phone: Joi.string().trim().allow('').max(40).optional(),
    dateOfBirth: Joi.string().trim().allow('').max(40).optional(),
    userId: Joi.string().trim().min(3).max(80).optional(),
    employeeId: Joi.string().trim().allow('').max(80).optional(),
    jobTitle: Joi.string().trim().allow('').max(120).optional(),
    department: Joi.string().trim().allow('').max(120).optional(),
    profilePic: Joi.string().allow('', null).optional(),
  }).min(1),
  changePassword: Joi.object({
    currentPassword: Joi.string().required(),
    newPassword: strongPasswordSchema(true),
  }),
  forgotPassword: Joi.object({
    email: Joi.string().trim().min(1).required(),
  }),
  resetPassword: Joi.object({
    token: Joi.string().trim().min(10).required(),
    password: strongPasswordSchema(true),
  }),
  loginTwoFactor: Joi.object({
    twoFactorToken: Joi.string().trim().min(20).required(),
    code: Joi.string().trim().pattern(/^[0-9]{6}$/).optional()
      .messages({ 'string.pattern.base': 'Enter the 6-digit authenticator code' }),
    backupCode: Joi.string().trim().min(8).max(24).optional(),
  }).or('code', 'backupCode'),
  verifyTwoFactorSetup: Joi.object({
    code: Joi.string().trim().pattern(/^[0-9]{6}$/).required()
      .messages({ 'string.pattern.base': 'Enter the 6-digit authenticator code' }),
  }),
  disableTwoFactor: Joi.object({
    password: Joi.string().required(),
    code: Joi.string().trim().pattern(/^[0-9]{6}$/).required()
      .messages({ 'string.pattern.base': 'Enter the 6-digit authenticator code' }),
  }),
  requestTwoFactorRecovery: Joi.object({
    twoFactorToken: Joi.string().trim().min(20).optional(),
    email: Joi.string().trim().min(1).optional(),
    password: Joi.string().optional(),
  }).or('twoFactorToken', 'email'),
  confirmTwoFactorRecovery: Joi.object({
    token: Joi.string().trim().min(10).required(),
  }),
};
