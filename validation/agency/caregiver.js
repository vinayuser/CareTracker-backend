const Joi = require('joi');
const { strongPasswordSchema } = require('../common/password');

module.exports = {
  setPassword: Joi.object({
    password: strongPasswordSchema(true),
  }),
  update: Joi.object({
    fullName: Joi.string().trim().min(1).max(200).optional(),
    email: Joi.string().email().optional(),
    userId: Joi.string().trim().min(1).max(100).optional(),
    phone: Joi.string().trim().allow('').optional(),
    employeeId: Joi.string().trim().allow('').optional(),
    dateOfBirth: Joi.string().allow('').optional(),
    status: Joi.string().valid('Active', 'Pending', 'Inactive').optional(),
    profilePic: Joi.string().allow('').optional(),
    regularWeeklyHours: Joi.number().positive().max(168).optional(),
    hourlyPayRate: Joi.number().min(0).max(10000).optional(),
    overtimeExtraPerHour: Joi.number().min(0).max(10000).optional(),
  }).min(1),
  updateStatus: Joi.object({
    status: Joi.string().valid('Active', 'Pending', 'Inactive').required(),
  }),
  sendEmail: Joi.object({
    subject: Joi.string().trim().min(1).max(200).required(),
    message: Joi.string().trim().min(1).max(5000).required(),
  }),
};
