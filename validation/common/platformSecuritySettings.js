const Joi = require('joi');

module.exports = {
  update: Joi.object({
    hipaaAutoLogoutEnabled: Joi.boolean().optional(),
    idleTimeoutMinutes: Joi.number().integer().min(1).max(240).optional(),
  }).min(1),
};
