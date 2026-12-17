const constants = require('../../common/constants');
const AdminLmsService = require('../../services/admin/adminLms.service');

module.exports.getOverview = async (req, res, next) => {
  try {
    const data = await AdminLmsService.getOverview();
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.listCourses = async (req, res, next) => {
  try {
    const data = await AdminLmsService.listCourses(req.query);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.listEnrollments = async (req, res, next) => {
  try {
    const data = await AdminLmsService.listEnrollments(req.query);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.listCourseReviews = async (req, res, next) => {
  try {
    const data = await AdminLmsService.listCourseReviews(req.params.id);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};

module.exports.listCertificates = async (req, res, next) => {
  try {
    const data = await AdminLmsService.listCertificates(req.query);
    return res.success(constants.MESSAGE.SUCCESS, data);
  } catch (error) {
    next(error);
  }
};
