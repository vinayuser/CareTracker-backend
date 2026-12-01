const Joi = require('joi');
const { strongPasswordSchema } = require('../common/password');

module.exports = {
  setPassword: Joi.object({
    password: strongPasswordSchema(true),
  }),
};
