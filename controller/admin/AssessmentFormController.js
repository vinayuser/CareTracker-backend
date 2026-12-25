const constants = require('../../common/constants');
const AssessmentFormService = require('../../services/admin/assessmentForm.service');
const AssessmentFormAiService = require('../../services/admin/assessmentFormAi.service');

module.exports.listAdmin = async (req, res, next) => {
  try {
    const data = await AssessmentFormService.listAdminForms(req, req.query || {});
    return res.success(constants.MESSAGE.LIST, data);
  } catch (error) {
    next(error);
  }
};

module.exports.getAdminById = async (req, res, next) => {
  try {
    const data = await AssessmentFormService.getAdminFormById(req, req.params.id);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.createAdmin = async (req, res, next) => {
  try {
    const data = await AssessmentFormService.createCustomForm(req, req.body || {});
    return res.success(constants.MESSAGE.RECORD_CREATED || constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.updateAdmin = async (req, res, next) => {
  try {
    const data = await AssessmentFormService.updateAdminForm(req, req.params.id, req.body || {});
    return res.success(constants.MESSAGE.RECORD_UPDATED, data);
  } catch (error) {
    next(error);
  }
};

module.exports.extractFromDocument = async (req, res, next) => {
  try {
    const data = await AssessmentFormAiService.extractFormFromDocument(req.file);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.aiRefine = async (req, res, next) => {
  try {
    const data = await AssessmentFormAiService.refineFormWithAi(req.body || {});
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.listAgencyAvailable = async (req, res, next) => {
  try {
    const data = await AssessmentFormService.listAgencyAvailableForms(req, req.query || {});
    return res.success(constants.MESSAGE.LIST, data);
  } catch (error) {
    next(error);
  }
};
