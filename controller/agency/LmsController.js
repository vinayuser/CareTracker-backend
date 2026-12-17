const LmsService = require('../../services/agency/lms.service');

module.exports.listCourses = async (req, res, next) => {
  try {
    const data = await LmsService.listCourses(req, req.query);
    return res.success('Courses loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.getCourse = async (req, res, next) => {
  try {
    const data = await LmsService.getCourse(req, req.params.id);
    return res.success('Course loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.createCourse = async (req, res, next) => {
  try {
    const data = await LmsService.createCourse(req, req.body || {});
    return res.success('Course created', data);
  } catch (error) {
    next(error);
  }
};

module.exports.updateCourse = async (req, res, next) => {
  try {
    const data = await LmsService.updateCourse(req, req.params.id, req.body || {});
    return res.success('Course updated', data);
  } catch (error) {
    next(error);
  }
};

module.exports.publishCourse = async (req, res, next) => {
  try {
    const data = await LmsService.publishCourse(req, req.params.id);
    return res.success('Course published', data);
  } catch (error) {
    next(error);
  }
};

module.exports.removeCourse = async (req, res, next) => {
  try {
    const data = await LmsService.removeCourse(req, req.params.id);
    return res.success('Course deleted', data);
  } catch (error) {
    next(error);
  }
};

module.exports.listLmsPayments = async (req, res, next) => {
  try {
    const data = await LmsService.listLmsPayments(req, req.query);
    return res.success('LMS payments loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.listEnrollments = async (req, res, next) => {
  try {
    const data = await LmsService.listEnrollments(req, req.params.id, req.query);
    return res.success('Enrollments loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.listCourseReviews = async (req, res, next) => {
  try {
    const data = await LmsService.listCourseReviews(req, req.params.id);
    return res.success('Course reviews loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.removeCourseReview = async (req, res, next) => {
  try {
    const data = await LmsService.removeCourseReview(req, req.params.id, req.params.enrollmentId);
    return res.success('Review removed', data);
  } catch (error) {
    next(error);
  }
};

module.exports.enrollCaregivers = async (req, res, next) => {
  try {
    const data = await LmsService.enrollCaregivers(
      req,
      req.params.id,
      req.body?.accountIds || [],
      { waivePayment: Boolean(req.body?.waivePayment) },
    );
    return res.success('Caregivers enrolled', data);
  } catch (error) {
    next(error);
  }
};

module.exports.signCertificate = async (req, res, next) => {
  try {
    const data = await LmsService.signCertificate(req, req.params.id, req.body || {});
    return res.success('Certificate issued', data);
  } catch (error) {
    next(error);
  }
};

module.exports.generateAssessmentQuestions = async (req, res, next) => {
  try {
    const data = await LmsService.generateAssessmentQuestions(req, req.params.id, req.body || {});
    return res.success('Assessment questions generated', data);
  } catch (error) {
    next(error);
  }
};

module.exports.generateLessonContent = async (req, res, next) => {
  try {
    const data = await LmsService.generateLessonContent(req, req.params.id, req.body || {});
    return res.success('Lesson content generated', data);
  } catch (error) {
    next(error);
  }
};

module.exports.uploadLessonCover = async (req, res, next) => {
  try {
    const data = await LmsService.uploadLessonCover(req, req.params.id);
    return res.success('Lesson cover uploaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.uploadLessonDocument = async (req, res, next) => {
  try {
    const data = await LmsService.uploadLessonDocument(req, req.params.id);
    return res.success('Lesson document uploaded', data);
  } catch (error) {
    if (error?.code === 'LIMIT_FILE_SIZE') {
      error.statusCode = 400;
      error.message = 'Document must be 2 MB or smaller';
    }
    next(error);
  }
};

module.exports.uploadCertificateTemplate = async (req, res, next) => {
  try {
    const data = await LmsService.uploadCertificateTemplate(req, req.params.id);
    return res.success('Certificate template uploaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.uploadCertificateAsset = async (req, res, next) => {
  try {
    const data = await LmsService.uploadCertificateAsset(req, req.params.id);
    return res.success('Certificate asset uploaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.getLmsBranding = async (req, res, next) => {
  try {
    const data = await LmsService.getLmsBranding(req);
    return res.success('LMS branding loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.updateLmsBranding = async (req, res, next) => {
  try {
    const data = await LmsService.updateLmsBranding(req, req.body || {});
    return res.success('LMS branding updated', data);
  } catch (error) {
    next(error);
  }
};

module.exports.uploadLmsBrandingAsset = async (req, res, next) => {
  try {
    const data = await LmsService.uploadLmsBrandingAsset(req);
    return res.success('LMS branding asset uploaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.applyForCertificate = async (req, res, next) => {
  try {
    const data = await LmsService.applyForCertificate(req, req.params.id);
    return res.success(data?.message || 'Certificate application submitted', data);
  } catch (error) {
    next(error);
  }
};

module.exports.listMyCourses = async (req, res, next) => {
  try {
    const data = await LmsService.listMyCourses(req);
    return res.success('My courses loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.listCatalog = async (req, res, next) => {
  try {
    const data = await LmsService.listCatalog(req, req.query || {});
    return res.success('Course catalog loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.selfEnroll = async (req, res, next) => {
  try {
    const data = await LmsService.selfEnroll(req, req.params.id);
    return res.success(
      data.needsPayment ? 'Enrolled — payment required to unlock' : 'Enrolled successfully',
      data,
    );
  } catch (error) {
    next(error);
  }
};

module.exports.getCourseOverview = async (req, res, next) => {
  try {
    const data = await LmsService.getCourseOverview(req, req.params.id);
    return res.success('Course overview loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.getMyCourse = async (req, res, next) => {
  try {
    const data = await LmsService.getMyCourse(req, req.params.id);
    return res.success('Course loaded', data);
  } catch (error) {
    next(error);
  }
};

module.exports.saveLessonVideoProgress = async (req, res, next) => {
  try {
    const data = await LmsService.saveLessonVideoProgress(
      req,
      req.params.id,
      req.params.lessonId,
      req.body || {},
    );
    return res.success('Video progress saved', data);
  } catch (error) {
    next(error);
  }
};

module.exports.completeLesson = async (req, res, next) => {
  try {
    const data = await LmsService.completeLesson(req, req.params.id, req.params.lessonId);
    return res.success('Lesson completed', data);
  } catch (error) {
    next(error);
  }
};

module.exports.submitAssessment = async (req, res, next) => {
  try {
    const data = await LmsService.submitAssessment(req, req.params.id, req.body || {});
    return res.success('Assessment submitted', data);
  } catch (error) {
    next(error);
  }
};

module.exports.createCoursePaymentIntent = async (req, res, next) => {
  try {
    const data = await LmsService.createCoursePaymentIntent(req, req.params.id);
    return res.success('Payment intent created', data);
  } catch (error) {
    next(error);
  }
};

module.exports.confirmCoursePayment = async (req, res, next) => {
  try {
    const data = await LmsService.confirmCoursePayment(req, req.params.id, req.body || {});
    return res.success('Payment confirmed', data);
  } catch (error) {
    next(error);
  }
};

module.exports.rateCourse = async (req, res, next) => {
  try {
    const data = await LmsService.rateCourse(req, req.params.id, req.body || {});
    return res.success('Course rated', data);
  } catch (error) {
    next(error);
  }
};
