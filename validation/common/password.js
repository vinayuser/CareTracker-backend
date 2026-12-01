const Joi = require('joi');

const PASSWORD_POLICY_MESSAGE =
  'Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character.';

const hasLower = (value) => /[a-z]/.test(value);
const hasUpper = (value) => /[A-Z]/.test(value);
const hasNumber = (value) => /[0-9]/.test(value);
const hasSpecial = (value) => /[^A-Za-z0-9]/.test(value);

const assertStrongPassword = (value = '') => {
  const password = String(value || '');
  if (password.length < 8 || password.length > 128) {
    const error = new Error(PASSWORD_POLICY_MESSAGE);
    error.statusCode = 400;
    throw error;
  }
  if (!hasLower(password) || !hasUpper(password) || !hasNumber(password) || !hasSpecial(password)) {
    const error = new Error(PASSWORD_POLICY_MESSAGE);
    error.statusCode = 400;
    throw error;
  }
  return password;
};

const strongPasswordSchema = (required = true) => {
  let schema = Joi.string()
    .min(8)
    .max(128)
    .custom((value, helpers) => {
      const password = String(value || '');
      if (!hasLower(password) || !hasUpper(password) || !hasNumber(password) || !hasSpecial(password)) {
        return helpers.error('password.policy');
      }
      return password;
    })
    .messages({
      'string.base': PASSWORD_POLICY_MESSAGE,
      'string.empty': 'Password is required',
      'string.min': PASSWORD_POLICY_MESSAGE,
      'string.max': 'Password must be at most 128 characters',
      'any.required': 'Password is required',
      'password.policy': PASSWORD_POLICY_MESSAGE,
    });

  schema = required ? schema.required() : schema.optional();
  return schema;
};

module.exports = {
  PASSWORD_POLICY_MESSAGE,
  assertStrongPassword,
  strongPasswordSchema,
};
