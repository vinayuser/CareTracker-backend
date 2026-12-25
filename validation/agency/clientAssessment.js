const Joi = require('joi');

const stringField = Joi.string().trim().allow('').optional();
const stringArray = Joi.array().items(Joi.string()).optional();
const packetFormsField = Joi.array().items(
  Joi.object({
    code: Joi.string().trim().required(),
    version: Joi.number().min(1).optional(),
    status: Joi.string().valid('active', 'archived').optional(),
    addedAt: Joi.any().optional(),
    archivedAt: Joi.any().optional(),
  }),
).optional();

module.exports = {
  create: Joi.object({
    assessorName: stringField,
    assessorTitle: stringField,
    assessorPhoto: stringField,
    assessmentDate: stringField,
    assessmentTypes: stringArray,
    formData: Joi.object().unknown(true).required(),
    packetForms: packetFormsField,
    status: Joi.string().valid('Enquiry', 'Quoted', 'Accepted', 'Declined').optional(),
  }),
  update: Joi.object({
    assessorName: stringField,
    assessorTitle: stringField,
    assessorPhoto: stringField,
    assessmentDate: stringField,
    assessmentTypes: stringArray,
    formData: Joi.object().unknown(true).optional(),
    packetForms: packetFormsField,
    status: Joi.string().valid('Enquiry', 'Quoted', 'Accepted', 'Declined').optional(),
  }),
  generateQuote: Joi.object({
    hourlyRate: Joi.number().min(0).required(),
    weeklyHours: Joi.number().min(0).required(),
    quotedMonthlyPrice: Joi.number().min(0).optional(),
    periodType: Joi.string().valid('week', '2weeks', '4weeks', 'month', 'custom').optional(),
    startDate: Joi.string().allow('').optional(),
    endDate: Joi.string().allow('').optional(),
    month: Joi.string().allow('').optional(),
  }),
};
