const crypto = require('crypto');
const Model = require('../../models/index');
const functions = require('../../common/functions');
const NotificationService = require('../common/notification.service');
const {
  getStripe,
  isConfigured: isStripeConfigured,
  dollarsToCents,
} = require('../common/stripe.service');
const AgencyStripeConnectService = require('./agencyStripeConnect.service');

const getAgencyAccount = (req) => req.agency_owner || req.hr || req.caregiver;

const getAgencyId = (req) => {
  const account = getAgencyAccount(req);
  const agencyId = account?.agencyId?._id || account?.agencyId;
  if (!agencyId) {
    const err = new Error('Agency not found for this account');
    err.statusCode = 400;
    throw err;
  }
  return agencyId;
};

const requireLmsEnabled = async (agencyId) => {
  const agency = await Model.AgencyModel.findById(agencyId)
    .select('lmsEnabled name legalName logoPath lmsBranding');
  if (!agency) {
    const err = new Error('Agency not found');
    err.statusCode = 404;
    throw err;
  }
  if (!agency.lmsEnabled) {
    const err = new Error('Learning platform is not enabled for this agency. Contact Caretraqer support.');
    err.statusCode = 403;
    throw err;
  }
  return agency;
};

const clampBrandSize = (value, fallback = 100) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(200, Math.max(50, Math.round(n)));
};

const formatLmsBranding = (agency) => {
  if (!agency) {
    return {
      agencyName: '',
      logoPath: '',
      logoName: '',
      logoUrl: '',
      logoSize: 100,
      watermarkPath: '',
      watermarkName: '',
      watermarkUrl: '',
      watermarkOpacity: 0.12,
      watermarkSize: 100,
    };
  }
  const branding = agency.lmsBranding || {};
  const logoPath = branding.logoPath || agency.logoPath || '';
  const watermarkPath = branding.watermarkPath || '';
  return {
    agencyName: agency.name || agency.legalName || '',
    logoPath,
    logoName: branding.logoName || '',
    logoUrl: logoPath ? functions.buildUploadUrl(logoPath) : '',
    logoSize: clampBrandSize(branding.logoSize, 100),
    watermarkPath,
    watermarkName: branding.watermarkName || '',
    watermarkUrl: watermarkPath ? functions.buildUploadUrl(watermarkPath) : '',
    watermarkOpacity: Math.min(1, Math.max(0, Number(branding.watermarkOpacity) || 0.12)),
    watermarkSize: clampBrandSize(branding.watermarkSize, 100),
  };
};

/** Overlay shared agency LMS branding onto a course certificate template for clients. */
const applyAgencyCertificateBranding = (certificateTemplate = {}, agency = null) => {
  const branding = formatLmsBranding(agency);
  return {
    ...certificateTemplate,
    agencyDisplayName: branding.agencyName,
    logoPath: branding.logoPath,
    logoName: branding.logoName,
    logoUrl: branding.logoUrl,
    logoSize: branding.logoSize,
    watermarkPath: branding.watermarkPath,
    watermarkName: branding.watermarkName,
    watermarkUrl: branding.watermarkUrl,
    watermarkOpacity: branding.watermarkOpacity,
    watermarkSize: branding.watermarkSize,
  };
};

const initialsFromName = (name = '') => {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
};

const MIN_READING_WORDS = 500;

const htmlToPlainText = (html = '') => String(html || '')
  .replace(/<br\s*\/?>/gi, ' ')
  .replace(/<\/p>/gi, ' ')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/\s+/g, ' ')
  .trim();

const htmlWordCount = (html = '') => {
  const plain = htmlToPlainText(html);
  if (!plain) return 0;
  return plain.split(/\s+/).filter(Boolean).length;
};

const lessonHasVideo = (lesson) => Boolean(String(lesson?.videoUrl || '').trim());
const lessonHasReadingContent = (lesson) => htmlWordCount(lesson?.contentHtml) >= MIN_READING_WORDS;
const lessonHasRequiredMaterial = (lesson) => lessonHasVideo(lesson) || lessonHasReadingContent(lesson);

const formatCourse = (doc, agency = null) => {
  const client = functions.toClientDoc(doc);
  if (!client) return null;
  client.agencyId = String(doc.agencyId?._id || doc.agencyId || '');
  client.lessonCount = Array.isArray(client.lessons) ? client.lessons.length : 0;
  client.durationLabel = formatDuration(client.durationMinutes);
  if (client.certificateTemplate) {
    let ct = client.certificateTemplate;
    if (ct.templatePdfPath) {
      ct.templatePdfUrl = functions.buildUploadUrl(ct.templatePdfPath);
    }
    if (ct.signatureImagePath) {
      ct.signatureImageUrl = functions.buildUploadUrl(ct.signatureImagePath);
    }
    ct.theme = ct.theme || 'classic';
    ct.backgroundStyle = ct.backgroundStyle || 'parchment';
    ct.primaryColor = ct.primaryColor || '#0B6E4F';
    ct.accentColor = ct.accentColor || '#C9A227';
    ct.bodyText = ct.bodyText || 'has successfully completed the training requirements for';
    // Agency name / logo / watermark always come from shared LMS branding.
    ct = applyAgencyCertificateBranding(ct, agency);
    client.certificateTemplate = ct;
  }
  const pricing = client.pricing || {};
  const isPaid = Boolean(pricing.isPaid) && Number(pricing.amount) > 0;
  const freePreviewLessons = Math.max(0, Number(pricing.freePreviewLessons) || 0);
  client.pricing = {
    isPaid,
    amount: isPaid ? Number(pricing.amount) || 0 : 0,
    currency: String(pricing.currency || 'usd').toLowerCase(),
    freePreviewLessons: isPaid ? freePreviewLessons : 0,
  };
  client.priceLabel = isPaid
    ? `$${Number(pricing.amount).toFixed(2)}`
    : 'Free';
  const rating = client.rating || {};
  client.rating = {
    average: Math.round((Number(rating.average) || 0) * 10) / 10,
    count: Number(rating.count) || 0,
  };
  const resolveUploadField = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw) || raw.startsWith('/api/')) return raw;
    return functions.buildUploadUrl(raw);
  };
  const isPlaceholderCover = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return true;
    return /unsplash\.com|images\.pexels\.com|picsum\.photos/i.test(raw);
  };

  const lessons = Array.isArray(client.lessons) ? client.lessons : [];
  client.lessons = lessons.map((lesson, index) => {
    const hasVideo = Boolean(String(lesson.videoUrl || '').trim());
    const wordCount = htmlWordCount(lesson.contentHtml);
    const hasReading = wordCount >= MIN_READING_WORDS;
    return {
      ...lesson,
      coverImageUrl: resolveUploadField(lesson.coverImageUrl),
      resources: Array.isArray(lesson.resources)
        ? lesson.resources.map((resource) => ({
          ...resource,
          url: resolveUploadField(resource.url),
        }))
        : [],
      isFreePreview: !isPaid || index < freePreviewLessons,
      wordCount,
      deliveryType: hasVideo ? 'video' : (hasReading ? 'reading' : 'incomplete'),
    };
  });
  client.coverImageUrl = resolveUploadField(client.coverImageUrl);
  // Course cards should show a real uploaded image — use the first lesson cover when
  // the course cover is empty or still a stock/AI placeholder.
  if (isPlaceholderCover(client.coverImageUrl)) {
    const lessonCover = client.lessons.find((lesson) => (
      lesson.coverImageUrl && !isPlaceholderCover(lesson.coverImageUrl)
    ))?.coverImageUrl;
    if (lessonCover) client.coverImageUrl = lessonCover;
  }
  const assessments = getCourseAssessments(doc);
  client.assessments = assessments.map((row) => {
    const formatted = functions.toClientDoc(row) || { ...row };
    formatted.id = String(row._id || row.id || formatted.id || '');
    formatted.questionCount = (row.questions || []).length;
    return formatted;
  });
  // Keep legacy assessment as the last checkpoint for older clients.
  const last = assessments[assessments.length - 1];
  client.assessment = {
    questions: last?.questions || client.assessment?.questions || [],
  };
  client.assessmentRequired = client.assessmentRequired !== false
    && (assessments.length > 0 || (client.assessment?.questions || []).length > 0);
  return client;
};

const getFreePreviewCount = (course) => {
  const isPaid = Boolean(course?.pricing?.isPaid) && Number(course?.pricing?.amount) > 0;
  if (!isPaid) return Number.POSITIVE_INFINITY;
  return Math.max(0, Number(course?.pricing?.freePreviewLessons) || 0);
};

const sortedLessons = (course) => {
  const lessons = [...(course?.lessons || [])];
  lessons.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  return lessons;
};

const normalizeQuestion = (q = {}) => ({
  ...(q._id || q.id ? { _id: q._id || q.id } : {}),
  prompt: String(q.prompt || '').slice(0, 400),
  options: Array.isArray(q.options) ? q.options.map((o) => String(o).slice(0, 200)).slice(0, 8) : [],
  correctIndex: Math.max(0, Number(q.correctIndex) || 0),
});

const normalizeAssessments = (assessments = [], lessons = []) => {
  const lessonOrders = (Array.isArray(lessons) ? lessons : []).map((l, i) => (
    Number.isFinite(Number(l.order)) ? Number(l.order) : i
  ));
  const fallbackOrder = lessonOrders.length ? Math.max(...lessonOrders) : 0;
  return (Array.isArray(assessments) ? assessments : [])
    .map((row, index) => {
      const rawId = row._id || row.id;
      const questions = Array.isArray(row.questions)
        ? row.questions.map(normalizeQuestion).filter((q) => q.prompt)
        : [];
      const next = {
        title: String(row.title || `Assessment ${index + 1}`).slice(0, 160),
        afterLessonOrder: Number.isFinite(Number(row.afterLessonOrder))
          ? Number(row.afterLessonOrder)
          : fallbackOrder,
        passScore: row.passScore === null || row.passScore === undefined || row.passScore === ''
          ? null
          : Math.max(50, Math.min(100, Number(row.passScore) || 80)),
        questions,
      };
      if (rawId && String(rawId).match(/^[a-f\d]{24}$/i)) next._id = rawId;
      return next;
    })
    .filter((row) => row.questions.length > 0)
    .sort((a, b) => Number(a.afterLessonOrder) - Number(b.afterLessonOrder));
};

/** Prefer assessments[]; fall back to legacy course.assessment as a final quiz. */
const getCourseAssessments = (course) => {
  if (Array.isArray(course?.assessments) && course.assessments.length) {
    return [...course.assessments].sort(
      (a, b) => Number(a.afterLessonOrder) - Number(b.afterLessonOrder),
    );
  }
  const legacyQuestions = course?.assessment?.questions || [];
  if (!legacyQuestions.length) return [];
  const lessons = sortedLessons(course);
  const lastOrder = lessons.length
    ? Number(lessons[lessons.length - 1].order) || lessons.length - 1
    : 0;
  return [{
    _id: null,
    id: 'legacy-final',
    title: 'Final assessment',
    afterLessonOrder: lastOrder,
    passScore: null,
    questions: legacyQuestions,
  }];
};

const assessmentKey = (assessment) => String(assessment?._id || assessment?.id || '');

const isAssessmentPassed = (enrollment, assessment) => {
  const key = assessmentKey(assessment);
  if (!key || key === 'legacy-final' || key === 'null') {
    return Boolean(enrollment?.quizPassed && enrollment?.assessmentSubmittedAt);
  }
  return (enrollment?.assessmentAttempts || []).some(
    (attempt) => String(attempt.assessmentId) === key && attempt.passed,
  );
};

const allAssessmentsPassed = (course, enrollment) => {
  const list = getCourseAssessments(course);
  if (!list.length) return true;
  return list.every((assessment) => isAssessmentPassed(enrollment, assessment));
};

const lessonOrderOf = (lesson, index = 0) => (
  Number.isFinite(Number(lesson?.order)) ? Number(lesson.order) : index
);

/** Lessons after a failed/missing checkpoint stay locked. */
const isLessonLockedByAssessment = (course, enrollment, lessonIndex) => {
  const lessons = sortedLessons(course);
  const assessments = getCourseAssessments(course);
  if (!assessments.length) return false;
  for (const assessment of assessments) {
    const gateOrder = Number(assessment.afterLessonOrder);
    const gateIndex = lessons.findIndex((lesson, idx) => lessonOrderOf(lesson, idx) === gateOrder);
    const resolvedGate = gateIndex >= 0 ? gateIndex : gateOrder;
    if (lessonIndex > resolvedGate && !isAssessmentPassed(enrollment, assessment)) {
      return true;
    }
  }
  return false;
};

/** Later lessons stay locked until earlier lessons are completed. */
const isLessonLockedBySequence = (course, enrollment, lessonIndex) => {
  if (lessonIndex <= 0) return false;
  const lessons = sortedLessons(course);
  const completed = new Set((enrollment?.completedLessonIds || []).map((id) => String(id)));
  for (let i = 0; i < lessonIndex; i += 1) {
    const prev = lessons[i];
    if (!prev) continue;
    if (!completed.has(String(prev._id || prev.id))) return true;
  }
  return false;
};

const isLessonLocked = (course, enrollment, lessonIndex) => (
  isLessonLockedByAssessment(course, enrollment, lessonIndex)
  || isLessonLockedBySequence(course, enrollment, lessonIndex)
);

/** Whether an assessment may be taken now (bound lesson done + earlier checkpoints passed). */
const isAssessmentUnlockedForEnrollment = (course, enrollment, assessment) => {
  if (!assessment) return false;
  if (isAssessmentPassed(enrollment, assessment)) return true;

  const lessons = sortedLessons(course);
  const completed = new Set((enrollment?.completedLessonIds || []).map((id) => String(id)));
  const assessments = getCourseAssessments(course)
    .slice()
    .sort((a, b) => Number(a.afterLessonOrder) - Number(b.afterLessonOrder));

  const gateOrder = Number(assessment.afterLessonOrder);
  const gateIndex = lessons.findIndex((lesson, idx) => lessonOrderOf(lesson, idx) === gateOrder);
  const resolvedGate = gateIndex >= 0 ? gateIndex : gateOrder;

  // All lessons up to the bound lesson must be completed.
  for (let i = 0; i <= resolvedGate; i += 1) {
    const lesson = lessons[i];
    if (!lesson) continue;
    if (!completed.has(String(lesson._id || lesson.id))) return false;
  }

  // Every earlier pathway assessment (sorted by lesson order) must already be passed.
  for (const prior of assessments) {
    if (assessmentKey(prior) === assessmentKey(assessment)) break;
    if (!isAssessmentPassed(enrollment, prior)) return false;
  }

  return true;
};

/** Next assessment that is due (prior lessons completed, earlier checkpoints passed). */
const getPendingAssessment = (course, enrollment) => {
  const assessments = getCourseAssessments(course)
    .slice()
    .sort((a, b) => Number(a.afterLessonOrder) - Number(b.afterLessonOrder));
  for (const assessment of assessments) {
    if (isAssessmentPassed(enrollment, assessment)) continue;
    // Stop at the first incomplete checkpoint — do not skip ahead.
    if (!isAssessmentUnlockedForEnrollment(course, enrollment, assessment)) return null;
    return assessment;
  }
  return null;
};

const passScoreForAssessment = (course, assessment) => (
  Number(assessment?.passScore) > 0
    ? Number(assessment.passScore)
    : (Number(course?.passScore) || 80)
);

const emitLmsEnrollmentNotifications = ({
  agencyId,
  course,
  caregiverIds = [],
  enrolledByName = '',
}) => {
  const title = course?.title || 'Training course';
  const courseId = String(course?._id || course?.id || '');
  NotificationService.emit(async () => {
    for (const caregiverId of caregiverIds) {
      // eslint-disable-next-line no-await-in-loop
      await NotificationService.notifyAccount(caregiverId, {
        type: NotificationService.TYPES.LMS_COURSE_ENROLLED,
        category: 'system',
        tone: 'success',
        title: 'Enrolled in training',
        body: enrolledByName
          ? `You were enrolled in "${title}" by ${enrolledByName}.`
          : `You enrolled in "${title}".`,
        actionUrl: `/caregiver/training/${courseId}`,
        actionLabel: 'Open course',
        entityType: 'lms_course',
        entityId: courseId,
        metadata: { courseId, courseTitle: title },
      });
    }
    if (caregiverIds.length) {
      await NotificationService.notifyAgency(agencyId, {
        type: NotificationService.TYPES.LMS_COURSE_ENROLLED,
        category: 'system',
        tone: 'info',
        title: 'Training enrollment',
        body: caregiverIds.length === 1
          ? `A caregiver was enrolled in "${title}".`
          : `${caregiverIds.length} caregivers were enrolled in "${title}".`,
        actionUrl: `/agency/lms/courses/${courseId}/enrollments`,
        actionLabel: 'View enrollments',
        entityType: 'lms_course',
        entityId: courseId,
        metadata: { courseId, courseTitle: title, count: caregiverIds.length },
      }, { moduleKey: 'AGENCY_LMS_COURSES' });
    }
  });
};

const emitLmsLessonCompletedNotification = ({
  agencyId,
  course,
  lesson,
  caregiverId,
  caregiverName = '',
}) => {
  const courseTitle = course?.title || 'Training course';
  const lessonTitle = lesson?.title || 'Lesson';
  const courseId = String(course?._id || course?.id || '');
  NotificationService.emit(async () => {
    await NotificationService.notifyAccount(caregiverId, {
      type: NotificationService.TYPES.LMS_LESSON_COMPLETED,
      category: 'system',
      tone: 'success',
      title: 'Lesson completed',
      body: `You completed "${lessonTitle}" in ${courseTitle}.`,
      actionUrl: `/caregiver/training/${courseId}`,
      actionLabel: 'Continue',
      entityType: 'lms_course',
      entityId: courseId,
      metadata: {
        courseId,
        lessonId: String(lesson?._id || lesson?.id || ''),
        lessonTitle,
      },
    });
    await NotificationService.notifyAgency(agencyId, {
      type: NotificationService.TYPES.LMS_LESSON_COMPLETED,
      category: 'system',
      tone: 'info',
      title: 'Lesson completed',
      body: `${caregiverName || 'A caregiver'} completed "${lessonTitle}" in ${courseTitle}.`,
      actionUrl: `/agency/lms/courses/${courseId}/enrollments`,
      actionLabel: 'View progress',
      entityType: 'lms_course',
      entityId: courseId,
      metadata: {
        courseId,
        caregiverId: String(caregiverId),
        lessonTitle,
      },
    }, { moduleKey: 'AGENCY_LMS_COURSES' });
  });
};

const emitLmsCertificateRequestedNotification = ({
  agencyId,
  course,
  caregiverId,
  caregiverName = '',
  certificateId,
}) => {
  const courseTitle = course?.title || 'Training course';
  const courseId = String(course?._id || course?.id || '');
  NotificationService.emit(async () => {
    await NotificationService.notifyAgency(agencyId, {
      type: NotificationService.TYPES.LMS_CERTIFICATE_REQUESTED,
      category: 'system',
      tone: 'warning',
      title: 'Certificate request',
      body: `${caregiverName || 'A caregiver'} requested a certificate for "${courseTitle}".`,
      actionUrl: `/agency/lms/courses/${courseId}/enrollments`,
      actionLabel: 'Review request',
      entityType: 'lms_certificate',
      entityId: certificateId ? String(certificateId) : courseId,
      metadata: {
        courseId,
        courseTitle,
        caregiverId: String(caregiverId || ''),
        certificateId: certificateId ? String(certificateId) : '',
      },
    }, { moduleKey: 'AGENCY_LMS_COURSES' });
  });
};

const emitLmsCertificateIssuedNotification = ({
  agencyId,
  course,
  caregiverId,
  certificateId,
  certificateCode = '',
  reissued = false,
}) => {
  const courseTitle = course?.title || 'Training course';
  const courseId = String(course?._id || course?.id || '');
  if (!caregiverId) return;
  NotificationService.emit(async () => {
    await NotificationService.notifyAccount(caregiverId, {
      type: NotificationService.TYPES.LMS_CERTIFICATE_ISSUED,
      category: 'system',
      tone: 'success',
      title: reissued ? 'Certificate reissued' : 'Certificate issued',
      body: reissued
        ? `Your certificate for "${courseTitle}" was updated by your agency.`
        : `Your certificate for "${courseTitle}" has been issued.`,
      actionUrl: '/caregiver/training?tab=certificates',
      actionLabel: 'View certificates',
      entityType: 'lms_certificate',
      entityId: certificateId ? String(certificateId) : courseId,
      metadata: {
        agencyId: String(agencyId || ''),
        courseId,
        courseTitle,
        certificateId: certificateId ? String(certificateId) : '',
        certificateCode,
      },
    });
  });
};

const emitLmsAssessmentSubmittedNotification = ({
  agencyId,
  course,
  assessment,
  caregiverId,
  caregiverName = '',
  score,
  passed,
  attemptNumber,
}) => {
  const courseTitle = course?.title || 'Training course';
  const assessmentTitle = assessment?.title || 'Assessment';
  const courseId = String(course?._id || course?.id || '');
  NotificationService.emit(async () => {
    await NotificationService.notifyAccount(caregiverId, {
      type: NotificationService.TYPES.LMS_ASSESSMENT_SUBMITTED,
      category: 'system',
      tone: passed ? 'success' : 'warning',
      title: passed ? 'Assessment passed' : 'Assessment submitted',
      body: passed
        ? `You passed "${assessmentTitle}" (${score}%) in ${courseTitle}.`
        : `You scored ${score}% on "${assessmentTitle}" in ${courseTitle}. Retake required to continue.`,
      actionUrl: `/caregiver/training/${courseId}`,
      actionLabel: 'Open course',
      entityType: 'lms_course',
      entityId: courseId,
      metadata: {
        courseId,
        assessmentId: String(assessment?._id || assessment?.id || ''),
        score,
        passed,
        attemptNumber,
      },
    });
    await NotificationService.notifyAgency(agencyId, {
      type: NotificationService.TYPES.LMS_ASSESSMENT_SUBMITTED,
      category: 'system',
      tone: passed ? 'success' : 'warning',
      title: 'Assessment submitted',
      body: `${caregiverName || 'A caregiver'} submitted "${assessmentTitle}" in ${courseTitle}: ${score}% (${passed ? 'passed' : 'not passed'}) · attempt ${attemptNumber}.`,
      actionUrl: `/agency/lms/courses/${courseId}/enrollments`,
      actionLabel: 'Review',
      entityType: 'lms_course',
      entityId: courseId,
      metadata: {
        courseId,
        caregiverId: String(caregiverId),
        assessmentTitle,
        score,
        passed,
        attemptNumber,
      },
    }, { moduleKey: 'AGENCY_LMS_COURSES' });
  });
};

const lessonIndexInCourse = (course, lessonId) => {
  const lessons = sortedLessons(course);
  return lessons.findIndex((l) => String(l._id || l.id) === String(lessonId));
};

const canAccessLesson = (course, enrollment, lessonId) => {
  if (!enrollmentNeedsPayment(enrollment)) return true;
  const index = lessonIndexInCourse(course, lessonId);
  if (index < 0) return false;
  return index < getFreePreviewCount(course);
};

const formatDuration = (minutes) => {
  const m = Math.max(0, Number(minutes) || 0);
  if (m < 60) return `${m} min`;
  const hours = Math.floor(m / 60);
  const rem = m % 60;
  if (!rem) return hours === 1 ? '1 Hour' : `${hours} Hours`;
  return `${hours}h ${rem}m`;
};

const enrollmentNeedsPayment = (enrollment) => enrollment?.paymentStatus === 'Pending';

const formatEnrollment = (doc, course, agency = null, { forCaregiver = false } = {}) => {
  const client = functions.toClientDoc(doc);
  if (!client) return null;
  client.agencyId = String(doc.agencyId?._id || doc.agencyId || '');
  client.courseId = String(doc.courseId?._id || doc.courseId || '');
  client.accountId = String(doc.accountId?._id || doc.accountId || '');
  client.needsPayment = enrollmentNeedsPayment(doc);
  client.canAccessContent = !enrollmentNeedsPayment(doc);
  client.hasFullAccess = !enrollmentNeedsPayment(doc);
  client.assessmentSubmitted = Boolean(doc.assessmentSubmittedAt)
    || (Array.isArray(doc.assessmentAttempts) && doc.assessmentAttempts.length > 0);
  client.assessmentAttempts = Array.isArray(doc.assessmentAttempts)
    ? doc.assessmentAttempts.map((attempt) => ({
      assessmentId: String(attempt.assessmentId || ''),
      assessmentTitle: attempt.assessmentTitle || '',
      attemptNumber: Number(attempt.attemptNumber) || 1,
      score: attempt.score,
      passScore: attempt.passScore,
      passed: Boolean(attempt.passed),
      answers: attempt.answers || [],
      submittedAt: attempt.submittedAt || null,
    }))
    : [];
  client.assessmentHistory = client.assessmentAttempts;
  client.lessonVideoProgress = Array.isArray(doc.lessonVideoProgress)
    ? doc.lessonVideoProgress.map((row) => ({
      lessonId: String(row.lessonId || ''),
      positionSeconds: Math.max(0, Number(row.positionSeconds) || 0),
      maxWatchedSeconds: Math.max(0, Number(row.maxWatchedSeconds) || 0),
      durationSeconds: Math.max(0, Number(row.durationSeconds) || 0),
      watched: Boolean(row.watched),
      watchedAt: row.watchedAt || null,
      updatedAt: row.updatedAt || null,
    }))
    : [];
  if (course) {
    const formattedCourse = formatCourse(course, agency);
    client.course = formattedCourse;
    client.freePreviewLessons = formattedCourse.pricing?.freePreviewLessons || 0;
    client.pendingAssessmentId = (() => {
      const pending = getPendingAssessment(course, doc);
      return pending ? assessmentKey(pending) : '';
    })();
    client.allAssessmentsPassed = allAssessmentsPassed(course, doc);
  }
  // Caregivers only see assessment results after they have submitted (Completed tab).
  if (forCaregiver) {
    const hasAnyAttempt = client.assessmentAttempts.some((a) => a.submittedAt)
      || Boolean(doc.assessmentSubmittedAt);
    if (!hasAnyAttempt) {
      delete client.quizScore;
      delete client.quizPassed;
      delete client.assessmentAnswers;
      client.assessmentAttempts = [];
    }
  }
  return client;
};

const resolveCertificateStatus = (course, enrollment, certificate) => {
  const certEnabled = course?.certificateTemplate?.enabled !== false;
  if (!certEnabled) return 'NotAvailable';
  if (certificate) {
    if (certificate.status === 'Pending') return 'Pending';
    if (certificate.signedAt) return 'Signed';
    if (certificate.status === 'Issued') return 'Issued';
  }
  const assessments = getCourseAssessments(course);
  const assessmentNeeded = course?.assessmentRequired !== false && assessments.length > 0;
  const lessonsDone = enrollment?.status === 'Completed'
    || (
      Array.isArray(course?.lessons)
      && Array.isArray(enrollment?.completedLessonIds)
      && course.lessons.length > 0
      && enrollment.completedLessonIds.length >= course.lessons.length
    );
  const assessmentOk = !assessmentNeeded || allAssessmentsPassed(course, enrollment);
  if (lessonsDone && assessmentOk) return 'Eligible';
  return 'InProgress';
};

const assertEnrollmentPaid = (enrollment) => {
  if (enrollmentNeedsPayment(enrollment)) {
    const err = new Error('Payment is required before accessing this course');
    err.statusCode = 402;
    throw err;
  }
};

const assertLessonAccess = (course, enrollment, lessonId) => {
  if (canAccessLesson(course, enrollment, lessonId)) return;
  const err = new Error('This lesson is locked. Purchase the course to unlock the remaining lessons.');
  err.statusCode = 402;
  throw err;
};

const recalculateCourseRating = async (courseId) => {
  const rows = await Model.LmsEnrollmentModel.find({
    courseId,
    ratingStars: { $gte: 1, $lte: 5 },
  }).select('ratingStars').lean();
  const count = rows.length;
  const average = count
    ? rows.reduce((sum, row) => sum + Number(row.ratingStars || 0), 0) / count
    : 0;
  await Model.LmsCourseModel.updateOne(
    { _id: courseId },
    {
      $set: {
        'rating.average': Math.round(average * 10) / 10,
        'rating.count': count,
      },
    },
  );
};

const formatCertificate = (doc) => {
  const client = functions.toClientDoc(doc);
  if (!client) return null;
  client.agencyId = String(doc.agencyId?._id || doc.agencyId || '');
  client.courseId = String(doc.courseId?._id || doc.courseId || '');
  client.accountId = String(doc.accountId?._id || doc.accountId || '');
  client.enrollmentId = String(doc.enrollmentId?._id || doc.enrollmentId || '');
  if (client.templatePdfPath && !client.templatePdfUrl) {
    client.templatePdfUrl = functions.buildUploadUrl(client.templatePdfPath);
  }
  return client;
};

const buildRecipientFields = (accountDoc = {}, course = {}) => {
  const recipientName = accountDoc.fullName || accountDoc.name || 'Learner';
  return {
    recipientName,
    recipientInitials: initialsFromName(recipientName),
    employeeId: accountDoc.employeeId || accountDoc.userId || '',
    courseTitle: course.title || '',
    certificateTitle: course.certificateTemplate?.title || 'Certificate of Completion',
    durationLabel: formatDuration(course.durationMinutes),
    templatePdfPath: course.certificateTemplate?.templatePdfPath || '',
    templatePdfUrl: course.certificateTemplate?.templatePdfPath
      ? functions.buildUploadUrl(course.certificateTemplate.templatePdfPath)
      : '',
  };
};

const parseGroqJson = (content) => {
  let text = String(content || '').trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const groqChatCompletion = async (apiKey, body) => {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(errText || `Groq API error ${response.status}`);
  }
  return response.json();
};

const fallbackCourseDraft = (payload) => {
  const title = payload.title || 'Untitled Course';
  const lessonCount = Math.min(12, Math.max(1, Number(payload.lessonCount) || 5));
  const durationMinutes = Number(payload.durationMinutes) || 60;
  const perLesson = Math.max(5, Math.round(durationMinutes / lessonCount));
  const blankManual = payload.useAi === false;
  const topics = [
    'Introduction & Safety Basics',
    'Infection Prevention',
    'Patient Mobility & Safety',
    'Communication & Reporting',
    'Emergency Response',
    'Documentation Best Practices',
    'Personal Care Techniques',
    'Ethics & Professional Conduct',
  ];

  const lessons = Array.from({ length: lessonCount }, (_, i) => ({
    title: blankManual ? `Lesson ${i + 1}` : (topics[i] || `Lesson ${i + 1}`),
    description: blankManual ? '' : `Core training for ${title} — lesson ${i + 1}.`,
    durationMinutes: perLesson,
    contentHtml: blankManual
      ? '<p></p>'
      : `<p>Review the key practices for <strong>${topics[i] || `Lesson ${i + 1}`}</strong> and apply them during daily care.</p>`,
    videoUrl: '',
    coverImageUrl: '',
    keyTopics: blankManual ? [] : [
      `${topics[i] || 'Topic'} fundamentals`,
      'Hands-on checklist',
      'Common mistakes to avoid',
    ],
    learningObjectives: blankManual
      ? []
      : [`Demonstrate understanding of ${topics[i] || `lesson ${i + 1}`}`],
    resources: [],
    order: i,
  }));

  return {
    title,
    description: payload.description
      || (blankManual ? '' : `Professional training course: ${title}. Designed for ${payload.targetAudience || 'caregivers'}.`),
    category: payload.category || 'Caregiver Training',
    level: payload.level || 'Beginner',
    targetAudience: payload.targetAudience || 'Caregiver',
    durationMinutes,
    learningFormat: payload.learningFormat || 'Mixed Learning',
    assessmentRequired: payload.assessmentRequired !== false,
    passScore: 80,
    additionalInstructions: payload.additionalInstructions || '',
    learningObjectives: blankManual ? [] : [
      `Understand core concepts of ${title}`,
      'Apply safe practices during client care',
      'Document and report issues correctly',
      'Follow agency policies and procedures',
      'Complete the final assessment successfully',
    ],
    lessons,
    assessment: {
      questions: [
        {
          prompt: `What is the primary goal of ${title}?`,
          options: [
            'Safe, person-centered care',
            'Faster visit completion only',
            'Skipping documentation',
            'Ignoring client preferences',
          ],
          correctIndex: 0,
        },
        {
          prompt: 'When should caregivers wash their hands?',
          options: [
            'Before and after client contact',
            'Only at the start of the shift',
            'Only if gloves are unavailable',
            'Never during a visit',
          ],
          correctIndex: 0,
        },
        {
          prompt: 'What should you do if you notice a safety hazard?',
          options: [
            'Report it promptly per agency policy',
            'Ignore it if the client seems fine',
            'Wait until the next weekly meeting',
            'Ask the client to fix it alone',
          ],
          correctIndex: 0,
        },
      ],
    },
  };
};

const generateAiDraft = async (payload) => {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return fallbackCourseDraft(payload);

  const lessonCount = Math.min(12, Math.max(1, Number(payload.lessonCount) || 5));
  const wants = payload.generate || {};

  const prompt = {
    role: 'user',
    content: `Create a healthcare caregiver LMS course as JSON only (no markdown).
Fields required:
{
  "title": string,
  "description": string,
  "learningObjectives": string[5],
  "lessons": [{ "title": string, "description": string, "durationMinutes": number, "keyTopics": string[3], "learningObjectives": string[2], "contentHtml": string }],
  "assessment": { "questions": [{ "prompt": string, "options": string[4], "correctIndex": number }] }
}
Constraints:
- Category: ${payload.category || 'Caregiver Training'}
- Level: ${payload.level || 'Beginner'}
- Audience: ${payload.targetAudience || 'Caregiver'}
- Title hint: ${payload.title || 'Personal Care & Patient Safety'}
- Description hint: ${payload.description || ''}
- Total duration minutes: ${payload.durationMinutes || 60}
- Exactly ${lessonCount} lessons
- Include ${Number(wants.quiz) === false ? 0 : 5} quiz questions if assessment is needed
- Additional instructions: ${payload.additionalInstructions || 'none'}
Keep content practical, professional, and suitable for home care agencies.`,
  };

  try {
    const data = await groqChatCompletion(apiKey, {
      model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
      temperature: 0.4,
      messages: [
        { role: 'system', content: 'You are an expert instructional designer for home care training. Reply with valid JSON only.' },
        prompt,
      ],
    });
    const parsed = parseGroqJson(data?.choices?.[0]?.message?.content);
    if (!parsed?.title || !Array.isArray(parsed.lessons) || !parsed.lessons.length) {
      return fallbackCourseDraft(payload);
    }
    const base = fallbackCourseDraft(payload);
    return {
      ...base,
      title: String(parsed.title).slice(0, 160),
      description: String(parsed.description || base.description).slice(0, 2000),
      learningObjectives: Array.isArray(parsed.learningObjectives) && parsed.learningObjectives.length
        ? parsed.learningObjectives.map((o) => String(o).slice(0, 240)).slice(0, 8)
        : base.learningObjectives,
      lessons: parsed.lessons.slice(0, lessonCount).map((lesson, i) => ({
        title: String(lesson.title || `Lesson ${i + 1}`).slice(0, 160),
        description: String(lesson.description || '').slice(0, 500),
        durationMinutes: Number(lesson.durationMinutes) || base.lessons[i]?.durationMinutes || 10,
        contentHtml: String(lesson.contentHtml || `<p>${lesson.description || ''}</p>`).slice(0, 100000),
        videoUrl: '',
        coverImageUrl: '',
        keyTopics: Array.isArray(lesson.keyTopics)
          ? lesson.keyTopics.map((t) => String(t).slice(0, 120)).slice(0, 6)
          : [],
        learningObjectives: Array.isArray(lesson.learningObjectives) && lesson.learningObjectives.length
          ? lesson.learningObjectives.map((o) => String(o).slice(0, 240)).filter(Boolean).slice(0, 6)
          : (base.lessons[i]?.learningObjectives || [
            `Demonstrate understanding of ${lesson.title || `lesson ${i + 1}`}`,
          ]),
        resources: [],
        order: i,
      })),
      assessment: {
        questions: Array.isArray(parsed.assessment?.questions)
          ? parsed.assessment.questions.slice(0, 10).map((q) => ({
            prompt: String(q.prompt || '').slice(0, 400),
            options: Array.isArray(q.options) ? q.options.map((o) => String(o).slice(0, 200)).slice(0, 6) : [],
            correctIndex: Math.max(0, Number(q.correctIndex) || 0),
          }))
          : base.assessment.questions,
      },
    };
  } catch {
    return fallbackCourseDraft(payload);
  }
};

const listCourses = async (req, query = {}) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const filter = { agencyId };
  if (query.status && query.status !== 'All') filter.status = query.status;
  if (query.search) {
    filter.title = { $regex: String(query.search).trim(), $options: 'i' };
  }

  const limit = Math.min(50, Math.max(1, Number(query.limit) || 9));
  const requestedPage = Math.max(1, Number(query.page) || 1);
  const total = await Model.LmsCourseModel.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / limit) || 1);
  const page = Math.min(requestedPage, totalPages);
  const skip = (page - 1) * limit;
  const rows = await Model.LmsCourseModel.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .skip(skip)
    .limit(limit)
    .lean();

  return {
    items: rows.map((row) => formatCourse(row, agency)),
    page,
    limit,
    total,
    totalPages,
    from: total === 0 ? 0 : skip + 1,
    to: Math.min(skip + rows.length, total),
  };
};

const getCourse = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  return formatCourse(course, agency);
};

const createCourse = async (req, payload = {}) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const draft = payload.useAi ? await generateAiDraft(payload) : fallbackCourseDraft(payload);

  const course = await Model.LmsCourseModel.create({
    agencyId,
    createdBy: account?._id || account?.id || null,
    title: payload.title || draft.title,
    description: payload.description || draft.description,
    category: payload.category || draft.category,
    level: payload.level || draft.level,
    targetAudience: payload.targetAudience || draft.targetAudience,
    durationMinutes: Number(payload.durationMinutes) || draft.durationMinutes,
    learningFormat: payload.learningFormat || draft.learningFormat,
    assessmentRequired: payload.assessmentRequired !== false,
    passScore: Number(payload.passScore) || 80,
    additionalInstructions: payload.additionalInstructions || '',
    learningObjectives: Array.isArray(payload.learningObjectives)
      ? payload.learningObjectives.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 12)
      : draft.learningObjectives,
    lessons: draft.lessons,
    assessment: draft.assessment,
    status: 'Draft',
  });

  return formatCourse(course, agency);
};

const updateCourse = async (req, courseId, payload = {}) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }

  const normalizeLessons = (lessons = []) => (Array.isArray(lessons) ? lessons : []).map((lesson, index) => {
    const rawId = lesson._id || lesson.id;
    const next = {
      title: String(lesson.title || `Lesson ${index + 1}`).slice(0, 160),
      description: String(lesson.description || '').slice(0, 8000),
      durationMinutes: Math.max(1, Number(lesson.durationMinutes) || 10),
      contentHtml: String(lesson.contentHtml || '').slice(0, 100000),
      videoUrl: String(lesson.videoUrl || ''),
      coverImageUrl: String(lesson.coverImageUrl || ''),
      keyTopics: Array.isArray(lesson.keyTopics)
        ? lesson.keyTopics.map((t) => String(t).slice(0, 120)).filter(Boolean).slice(0, 12)
        : [],
      learningObjectives: Array.isArray(lesson.learningObjectives)
        ? lesson.learningObjectives.map((o) => String(o).trim()).filter(Boolean).slice(0, 12)
        : [],
      resources: Array.isArray(lesson.resources)
        ? lesson.resources.map((r) => ({
          name: String(r?.name || 'Resource').slice(0, 160),
          url: String(r?.url || '').slice(0, 1000),
          type: ['pdf', 'link', 'doc', 'other'].includes(r?.type) ? r.type : 'link',
        })).filter((r) => r.url)
        : [],
      order: index,
    };
    if (rawId && String(rawId).match(/^[a-f\d]{24}$/i)) next._id = rawId;
    return next;
  });

  const fields = [
    'title', 'description', 'category', 'level', 'targetAudience',
    'durationMinutes', 'learningFormat', 'assessmentRequired', 'passScore',
    'additionalInstructions', 'learningObjectives', 'coverImageUrl',
  ];
  fields.forEach((key) => {
    if (payload[key] === undefined) return;
    if (key === 'learningObjectives') {
      course.learningObjectives = Array.isArray(payload.learningObjectives)
        ? payload.learningObjectives.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 12)
        : [];
      return;
    }
    course[key] = payload[key];
  });

  if (payload.lessons !== undefined) {
    const normalizedLessons = normalizeLessons(payload.lessons);
    // Only enforce video/reading completeness when the course will remain/become Published.
    // Allows unpublishing Published → Draft even if some lessons are still incomplete.
    const nextStatus = payload.status !== undefined ? payload.status : course.status;
    if (nextStatus === 'Published') {
      assertLessonsHaveVideo(normalizedLessons);
    }
    course.lessons = normalizedLessons;
    course.markModified('lessons');
    const lessonTotal = course.lessons.reduce(
      (sum, lesson) => sum + (Number(lesson.durationMinutes) || 0),
      0,
    );
    if (lessonTotal > 0) course.durationMinutes = lessonTotal;

    const existingCover = String(course.coverImageUrl || '').trim();
    const coverIsPlaceholder = !existingCover
      || /unsplash\.com|images\.pexels\.com|picsum\.photos/i.test(existingCover);
    if (coverIsPlaceholder) {
      const lessonCover = normalizedLessons.find((lesson) => {
        const url = String(lesson.coverImageUrl || '').trim();
        return url && !/unsplash\.com|images\.pexels\.com|picsum\.photos/i.test(url);
      })?.coverImageUrl;
      if (lessonCover) course.coverImageUrl = lessonCover;
    }
  }

  if (payload.assessments !== undefined || payload.assessment !== undefined) {
    let nextAssessments = payload.assessments;
    if (nextAssessments === undefined && payload.assessment) {
      const lessons = course.lessons || [];
      const lastOrder = lessons.length
        ? Number(lessons[lessons.length - 1].order) || lessons.length - 1
        : 0;
      nextAssessments = [{
        title: 'Final assessment',
        afterLessonOrder: lastOrder,
        questions: payload.assessment.questions || [],
      }];
    }
    const normalized = normalizeAssessments(nextAssessments, course.lessons || []);
    course.assessments = normalized;
    course.markModified('assessments');
    const last = normalized[normalized.length - 1];
    course.assessment = { questions: last?.questions || [] };
    course.markModified('assessment');
    if (normalized.length > 0) course.assessmentRequired = true;
  }

  if (payload.certificateTemplate && typeof payload.certificateTemplate === 'object') {
    const next = payload.certificateTemplate;
    const prev = course.certificateTemplate?.toObject?.() || course.certificateTemplate || {};
    const keep = (key, fallback = '') => (
      next[key] !== undefined ? next[key] : (prev[key] || fallback)
    );
    // Logo / watermark / agency name live on agency.lmsBranding — not per course.
    course.certificateTemplate = {
      ...prev,
      enabled: next.enabled !== undefined ? next.enabled : prev.enabled,
      title: keep('title', 'Certificate of Completion'),
      description: keep('description'),
      bodyText: keep('bodyText', 'has successfully completed the training requirements for'),
      footerText: keep('footerText'),
      theme: keep('theme', 'classic'),
      backgroundStyle: keep('backgroundStyle', 'parchment'),
      primaryColor: keep('primaryColor', '#0B6E4F'),
      accentColor: keep('accentColor', '#C9A227'),
      signerName: keep('signerName'),
      signerLabel: keep('signerLabel', 'Authorized Signature'),
      signatureText: keep('signatureText'),
      signatureStyleId: keep('signatureStyleId', 'great-vibes'),
      signatureImagePath: keep('signatureImagePath'),
      signatureImageName: keep('signatureImageName'),
      signatureDataUrl: keep('signatureDataUrl'),
      templatePdfPath: keep('templatePdfPath'),
      templatePdfName: keep('templatePdfName'),
      includeFullName: next.includeFullName !== undefined ? next.includeFullName : prev.includeFullName,
      includeInitials: next.includeInitials !== undefined ? next.includeInitials : prev.includeInitials,
      includeEmployeeId: next.includeEmployeeId !== undefined ? next.includeEmployeeId : prev.includeEmployeeId,
      includeCompletionDate: next.includeCompletionDate !== undefined ? next.includeCompletionDate : prev.includeCompletionDate,
      includeCourseTitle: next.includeCourseTitle !== undefined ? next.includeCourseTitle : prev.includeCourseTitle,
      includeCertificateCode: next.includeCertificateCode !== undefined ? next.includeCertificateCode : prev.includeCertificateCode,
      requireApplication: next.requireApplication !== undefined ? next.requireApplication : prev.requireApplication,
    };
    course.markModified('certificateTemplate');
  }

  if (payload.pricing && typeof payload.pricing === 'object') {
    const next = payload.pricing;
    const isPaid = Boolean(next.isPaid);
    const amount = Math.max(0, Number(next.amount) || 0);
    const lessonCount = Array.isArray(course.lessons) ? course.lessons.length : 0;
    let freePreviewLessons = Math.max(0, Number(next.freePreviewLessons));
    if (!Number.isFinite(freePreviewLessons)) {
      freePreviewLessons = Number(course.pricing?.freePreviewLessons) || 1;
    }
    if (lessonCount > 0) freePreviewLessons = Math.min(freePreviewLessons, lessonCount);
    if (isPaid && amount <= 0) {
      const err = new Error('Paid courses require a price greater than 0');
      err.statusCode = 400;
      throw err;
    }
    course.pricing = {
      isPaid,
      amount: isPaid ? amount : 0,
      currency: String(next.currency || course.pricing?.currency || 'usd').toLowerCase(),
      freePreviewLessons: isPaid ? freePreviewLessons : 0,
    };
    course.markModified('pricing');
  }

  if (payload.status === 'Published') {
    assertLessonsHaveVideo(course.lessons || []);
    course.status = 'Published';
    course.publishedAt = course.publishedAt || new Date();
  } else if (payload.status === 'Draft' || payload.status === 'Archived') {
    course.status = payload.status;
  }

  await course.save();
  return formatCourse(course, agency);
};

const resourceTypeFromName = (filename = '') => {
  const ext = String(filename).toLowerCase().split('.').pop();
  if (ext === 'pdf') return 'pdf';
  if (['doc', 'docx'].includes(ext)) return 'doc';
  return 'other';
};

/** Every lesson needs either a video URL or reading content with ≥500 words. */
const assertLessonsHaveVideo = (lessons = []) => {
  const missing = (Array.isArray(lessons) ? lessons : [])
    .map((lesson, index) => ({ lesson, index }))
    .filter(({ lesson }) => !lessonHasRequiredMaterial(lesson));
  if (!missing.length) return;
  const labels = missing
    .slice(0, 3)
    .map(({ lesson, index }) => lesson.title || `Lesson ${index + 1}`)
    .join(', ');
  const err = new Error(
    missing.length === 1
      ? `Add a video URL or at least ${MIN_READING_WORDS} words of reading content for "${labels}"`
      : `Every lesson needs a video or ${MIN_READING_WORDS}+ words of reading content (missing: ${labels}${missing.length > 3 ? '…' : ''})`,
  );
  err.statusCode = 400;
  throw err;
};

const uploadLessonDocument = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  if (!req.file) {
    const err = new Error('Document file is required');
    err.statusCode = 400;
    throw err;
  }
  if (req.file.size > 2 * 1024 * 1024) {
    const err = new Error('Document must be 2 MB or smaller');
    err.statusCode = 400;
    throw err;
  }

  const relativePath = `lms-lesson-docs/${String(agencyId)}/${req.file.filename}`;
  const resource = {
    name: String(req.file.originalname || req.file.filename).slice(0, 160),
    url: relativePath,
    type: resourceTypeFromName(req.file.originalname || req.file.filename),
  };

  const lessonId = String(req.query?.lessonId || req.body?.lessonId || '').trim();
  if (lessonId) {
    const lesson = (course.lessons || []).find(
      (row) => String(row._id) === lessonId || String(row.id) === lessonId,
    );
    if (!lesson) {
      const err = new Error('Lesson not found — save the lesson first, then upload documents');
      err.statusCode = 404;
      throw err;
    }
    lesson.resources = [...(lesson.resources || []), resource];
    course.markModified('lessons');
    await course.save();
    return formatCourse(course, agency);
  }

  return {
    resource: {
      ...resource,
      url: functions.buildUploadUrl(relativePath),
    },
  };
};

const uploadLessonCover = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  if (!req.file) {
    const err = new Error('Image file is required');
    err.statusCode = 400;
    throw err;
  }

  const relativePath = `lms-certificates/${String(agencyId)}/${req.file.filename}`;
  const lessonId = String(req.query?.lessonId || req.body?.lessonId || '').trim();
  if (lessonId) {
    const lesson = (course.lessons || []).find(
      (row) => String(row._id) === lessonId || String(row.id) === lessonId,
    );
    if (!lesson) {
      const err = new Error('Lesson not found');
      err.statusCode = 404;
      throw err;
    }
    lesson.coverImageUrl = relativePath;
    course.markModified('lessons');
    // Keep course card image in sync with uploaded lesson art.
    const existingCover = String(course.coverImageUrl || '').trim();
    const coverIsPlaceholder = !existingCover
      || /unsplash\.com|images\.pexels\.com|picsum\.photos/i.test(existingCover);
    const lessonIndex = (course.lessons || []).findIndex(
      (row) => String(row._id) === lessonId || String(row.id) === lessonId,
    );
    if (coverIsPlaceholder || lessonIndex === 0) {
      course.coverImageUrl = relativePath;
    }
    await course.save();
    return formatCourse(course, agency);
  }

  // No lessonId — treat as course cover upload.
  course.coverImageUrl = relativePath;
  await course.save();
  return formatCourse(course, agency);
};

const uploadCertificateTemplate = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  if (!req.file) {
    const err = new Error('PDF file is required');
    err.statusCode = 400;
    throw err;
  }

  const relativePath = `lms-certificates/${String(agencyId)}/${req.file.filename}`;
  course.certificateTemplate = {
    ...(course.certificateTemplate?.toObject?.() || course.certificateTemplate || {}),
    enabled: true,
    templatePdfPath: relativePath,
    templatePdfName: req.file.originalname || req.file.filename,
  };
  course.markModified('certificateTemplate');
  await course.save();
  return formatCourse(course, agency);
};

/** Course-level signature image only — logo/watermark are agency LMS branding. */
const uploadCertificateAsset = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  if (!req.file) {
    const err = new Error('Image file is required');
    err.statusCode = 400;
    throw err;
  }

  const assetType = String(req.query?.assetType || req.body?.assetType || '').toLowerCase();
  if (assetType !== 'signature') {
    const err = new Error('Logo and watermark are managed under LMS → Certificate branding');
    err.statusCode = 400;
    throw err;
  }

  const relativePath = `lms-certificates/${String(agencyId)}/${req.file.filename}`;
  const name = req.file.originalname || req.file.filename;
  const prev = course.certificateTemplate?.toObject?.() || course.certificateTemplate || {};
  course.certificateTemplate = {
    ...prev,
    enabled: true,
    signatureImagePath: relativePath,
    signatureImageName: name,
    signatureDataUrl: '',
  };
  course.markModified('certificateTemplate');
  await course.save();
  return formatCourse(course, agency);
};

const getLmsBranding = async (req) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  return formatLmsBranding(agency);
};

const updateLmsBranding = async (req, payload = {}) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const prev = agency.lmsBranding?.toObject?.() || agency.lmsBranding || {};
  let opacity = prev.watermarkOpacity;
  if (payload.watermarkOpacity !== undefined) {
    opacity = Math.min(1, Math.max(0, Number(payload.watermarkOpacity)));
  }
  const logoSize = payload.logoSize !== undefined
    ? clampBrandSize(payload.logoSize, 100)
    : clampBrandSize(prev.logoSize, 100);
  const watermarkSize = payload.watermarkSize !== undefined
    ? clampBrandSize(payload.watermarkSize, 100)
    : clampBrandSize(prev.watermarkSize, 100);
  agency.lmsBranding = {
    logoPath: prev.logoPath || '',
    logoName: prev.logoName || '',
    logoSize,
    watermarkPath: prev.watermarkPath || '',
    watermarkName: prev.watermarkName || '',
    watermarkOpacity: Number.isFinite(opacity) ? opacity : 0.12,
    watermarkSize,
  };
  agency.markModified('lmsBranding');
  await agency.save();
  return formatLmsBranding(agency);
};

const uploadLmsBrandingAsset = async (req) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  if (!req.file) {
    const err = new Error('Image file is required');
    err.statusCode = 400;
    throw err;
  }
  const assetType = String(req.query?.assetType || req.body?.assetType || '').toLowerCase();
  if (!['logo', 'watermark'].includes(assetType)) {
    const err = new Error('assetType must be logo or watermark');
    err.statusCode = 400;
    throw err;
  }

  const relativePath = `lms-certificates/${String(agencyId)}/${req.file.filename}`;
  const name = req.file.originalname || req.file.filename;
  const prev = agency.lmsBranding?.toObject?.() || agency.lmsBranding || {};
  const next = {
    logoPath: prev.logoPath || '',
    logoName: prev.logoName || '',
    logoSize: clampBrandSize(prev.logoSize, 100),
    watermarkPath: prev.watermarkPath || '',
    watermarkName: prev.watermarkName || '',
    watermarkOpacity: Math.min(1, Math.max(0, Number(prev.watermarkOpacity) || 0.12)),
    watermarkSize: clampBrandSize(prev.watermarkSize, 100),
  };
  if (assetType === 'logo') {
    next.logoPath = relativePath;
    next.logoName = name;
  } else {
    next.watermarkPath = relativePath;
    next.watermarkName = name;
  }
  agency.lmsBranding = next;
  agency.markModified('lmsBranding');
  await agency.save();
  return formatLmsBranding(agency);
};

const fallbackAssessmentQuestions = (course, lesson, count) => {
  const topic = lesson?.title || course?.title || 'caregiver training';
  const bank = [
    {
      prompt: `What is the most important safety practice related to ${topic}?`,
      options: [
        'Follow agency policy and use approved techniques',
        'Skip documentation if the visit was short',
        'Only report issues at the end of the month',
        'Ask the client to handle risks alone',
      ],
      correctIndex: 0,
    },
    {
      prompt: `When should a caregiver escalate concerns during ${topic}?`,
      options: [
        'Promptly, according to agency reporting procedures',
        'Only if the client asks them to',
        'After waiting one full week',
        'Never — caregivers should not escalate',
      ],
      correctIndex: 0,
    },
    {
      prompt: `Which action best protects client dignity during ${topic}?`,
      options: [
        'Explain steps, maintain privacy, and involve the client when possible',
        'Rush through care without explanation',
        'Leave doors open for convenience',
        'Ignore client preferences to save time',
      ],
      correctIndex: 0,
    },
    {
      prompt: `What should you do before starting ${topic} tasks?`,
      options: [
        'Wash hands / use PPE as required and confirm the care plan',
        'Begin immediately without checking supplies',
        'Skip introductions if you visited yesterday',
        'Leave equipment setup for the next shift',
      ],
      correctIndex: 0,
    },
    {
      prompt: `How should documentation be handled after ${topic}?`,
      options: [
        'Record accurate, timely notes per agency policy',
        'Wait until the end of the week to document',
        'Only document if something went wrong',
        'Ask the client to write the note',
      ],
      correctIndex: 0,
    },
    {
      prompt: `What is a key infection-control habit for caregivers?`,
      options: [
        'Hand hygiene before and after client contact',
        'Reuse gloves between clients to save supplies',
        'Wash hands only at the start of the day',
        'Avoid hand hygiene when wearing a mask',
      ],
      correctIndex: 0,
    },
    {
      prompt: `If equipment looks damaged during care, you should:`,
      options: [
        'Stop using it and report it according to policy',
        'Continue using it carefully',
        'Hide it and finish the visit',
        'Ask the client to repair it',
      ],
      correctIndex: 0,
    },
    {
      prompt: `Best practice for communication with clients is to:`,
      options: [
        'Speak clearly, listen actively, and confirm understanding',
        'Use only medical jargon',
        'Avoid answering client questions',
        'Speak only to family members',
      ],
      correctIndex: 0,
    },
    {
      prompt: `When is it appropriate to share client information?`,
      options: [
        'Only with authorized team members as needed for care',
        'With friends outside work for advice',
        'On social media if names are removed',
        'With any household visitor who asks',
      ],
      correctIndex: 0,
    },
    {
      prompt: `If you are unsure about a care step, you should:`,
      options: [
        'Check the care plan / ask a supervisor before proceeding',
        'Guess based on similar past visits',
        'Skip the step entirely without noting it',
        'Ask the client to invent the procedure',
      ],
      correctIndex: 0,
    },
  ];
  return bank.slice(0, count);
};

const fallbackLessonReadingHtml = (course, lesson, minWords = MIN_READING_WORDS) => {
  const title = String(lesson?.title || 'this lesson').trim() || 'this lesson';
  const topics = (lesson?.keyTopics || []).map((t) => String(t).trim()).filter(Boolean);
  const objectives = (lesson?.learningObjectives || []).map((o) => String(o).trim()).filter(Boolean);
  const description = String(lesson?.description || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const paragraphs = [
    `This lesson, "${title}", is designed for ${course?.targetAudience || 'caregivers'} working in home care. `
      + 'It explains practical expectations, safety-first habits, and how to apply the material during real visits. '
      + (description ? `Lesson focus: ${description}. ` : '')
      + 'Read carefully, note key steps, and be ready to demonstrate understanding on the job.',
    `During ${title}, caregivers should prepare the environment, communicate clearly with the client, and follow agency policy. `
      + 'Always introduce yourself, confirm identity when required, wash or sanitize hands, and gather needed supplies before starting care. '
      + 'Watch for changes in condition, document accurately, and escalate concerns to a supervisor promptly.',
    'Core practice includes person-centered care, dignity and privacy, infection prevention, safe body mechanics, '
      + 'and respectful communication with clients and families. Use plain language, confirm understanding, '
      + 'and never leave unsafe conditions unreported.',
    topics.length
      ? `Key topics for this lesson include: ${topics.join('; ')}. Expand each topic with examples from daily caregiving, common mistakes to avoid, and what “good” looks like during a visit.`
      : 'Cover introduction, step-by-step procedure, safety checkpoints, documentation, and a short end-of-lesson self-check.',
    objectives.length
      ? `By the end of this lesson, caregivers should be able to: ${objectives.join('; ')}.`
      : `By the end of this lesson, caregivers should be able to explain the purpose of ${title}, apply the main steps safely, and document completed work.`,
    'Close the lesson by reviewing emergency actions, when to call for help, and how this content connects to the next lesson or assessment. '
      + 'Encourage caregivers to ask clarifying questions and practice skills under supervision when required.',
  ];

  // Pad with practical scenario text until we clear the minimum word gate.
  const scenario = `Scenario practice for "${title}": Imagine arriving at a client home, completing hand hygiene, `
    + 'reviewing the care plan, explaining the task, performing the skill with safety checks, observing the client response, '
    + 'cleaning up, documenting outcomes, and reporting anything unusual. Repeat this workflow until it feels automatic. '
    + 'Include reminders about PPE, fall prevention, cultural sensitivity, and confidentiality under HIPAA.';

  let html = `<h2>${title}</h2>`
    + paragraphs.map((p) => `<p>${p}</p>`).join('')
    + (topics.length
      ? `<h3>Key topics</h3><ul>${topics.map((t) => `<li>${t}</li>`).join('')}</ul>`
      : '')
    + `<h3>Practice scenario</h3><p>${scenario}</p>`;

  let guard = 0;
  while (htmlWordCount(html) < minWords && guard < 12) {
    html += `<p>${scenario} Additional detail ${guard + 1}: reinforce observation skills, calm communication, `
      + 'accurate charting, and asking for help early when unsure. Consistency protects clients and caregivers alike.</p>';
    guard += 1;
  }
  return html;
};

/** Generate lesson reading HTML (AI) with at least minWords (default 500). */
const generateLessonContent = async (req, courseId, payload = {}) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }

  const lessons = sortedLessons(course);
  const lessonOrder = Number.isFinite(Number(payload.lessonOrder))
    ? Number(payload.lessonOrder)
    : null;
  const lessonIndex = Number.isFinite(Number(payload.lessonIndex))
    ? Number(payload.lessonIndex)
    : -1;
  const lesson = (lessonOrder !== null
    ? lessons.find((row, idx) => lessonOrderOf(row, idx) === lessonOrder)
    : null)
    || (lessonIndex >= 0 ? lessons[lessonIndex] : null)
    || lessons[0];

  if (!lesson) {
    const err = new Error('Lesson not found');
    err.statusCode = 404;
    throw err;
  }

  const minWords = Math.min(2000, Math.max(MIN_READING_WORDS, Number(payload.minWords) || MIN_READING_WORDS));
  const titleHint = String(payload.title || lesson.title || 'Lesson').slice(0, 160);
  const descriptionHint = String(
    payload.description
    || lesson.description
    || '',
  ).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  const topics = Array.isArray(payload.keyTopics) && payload.keyTopics.length
    ? payload.keyTopics.map((t) => String(t).slice(0, 120)).filter(Boolean).slice(0, 8)
    : (lesson.keyTopics || []).map((t) => String(t).slice(0, 120)).filter(Boolean).slice(0, 8);
  const objectives = Array.isArray(payload.learningObjectives) && payload.learningObjectives.length
    ? payload.learningObjectives.map((o) => String(o).slice(0, 240)).filter(Boolean).slice(0, 6)
    : (lesson.learningObjectives || []).map((o) => String(o).slice(0, 240)).filter(Boolean).slice(0, 6);

  let contentHtml = fallbackLessonReadingHtml(
    course,
    { ...lesson, title: titleHint, description: descriptionHint, keyTopics: topics, learningObjectives: objectives },
    minWords,
  );
  let generatedWithAi = false;

  const apiKey = process.env.GROQ_API_KEY;
  if (apiKey) {
    try {
      const data = await groqChatCompletion(apiKey, {
        model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
        temperature: 0.45,
        max_tokens: 6000,
        messages: [
          {
            role: 'system',
            content: 'You write caregiver LMS lesson reading content as HTML only. No markdown fences.',
          },
          {
            role: 'user',
            content: `Write lesson reading content as HTML for a home-care caregiver training course.
Return JSON only:
{ "contentHtml": string, "wordCount": number }

Requirements:
- contentHtml must contain at least ${minWords} words of substantive training text
- Use simple HTML only: h2, h3, p, ul, ol, li, strong, em
- No scripts, styles, images, or external links
- Practical, professional, and suitable for ${course.targetAudience || 'Caregiver'}
- Structure: introduction, step-by-step guidance, safety notes, documentation tips, short summary
Course: ${course.title}
Category: ${course.category || 'Caregiver Training'}
Level: ${course.level || 'Beginner'}
Lesson title: ${titleHint}
Lesson description: ${descriptionHint || 'none'}
Key topics: ${topics.join(', ') || 'general caregiving'}
Learning objectives: ${objectives.join('; ') || 'none'}
Additional instructions: ${String(payload.additionalInstructions || '').slice(0, 400) || 'none'}`,
          },
        ],
      });
      const parsed = parseGroqJson(data?.choices?.[0]?.message?.content);
      const html = String(parsed?.contentHtml || '').trim();
      if (html && htmlWordCount(html) >= Math.min(minWords, 400)) {
        contentHtml = html.slice(0, 100000);
        generatedWithAi = true;
        // If AI under-shot the gate, append fallback padding rather than failing.
        if (htmlWordCount(contentHtml) < minWords) {
          contentHtml += fallbackLessonReadingHtml(
            course,
            { ...lesson, title: titleHint, description: descriptionHint, keyTopics: topics, learningObjectives: objectives },
            minWords - htmlWordCount(contentHtml) + 40,
          ).replace(/^<h2>[\s\S]*?<\/h2>/, '');
        }
      }
    } catch {
      // Keep fallback HTML
    }
  }

  return {
    contentHtml,
    wordCount: htmlWordCount(contentHtml),
    minWords,
    lessonTitle: titleHint,
    generatedWithAi,
  };
};

/** Generate assessment questions (AI) for placement after a lesson. */
const generateAssessmentQuestions = async (req, courseId, payload = {}) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }

  const questionCount = Math.min(10, Math.max(1, Number(payload.questionCount) || 5));
  const afterLessonOrder = Number.isFinite(Number(payload.afterLessonOrder))
    ? Number(payload.afterLessonOrder)
    : null;
  const lessons = sortedLessons(course);
  const lesson = afterLessonOrder === null
    ? lessons[lessons.length - 1]
    : lessons.find((row, idx) => lessonOrderOf(row, idx) === afterLessonOrder)
      || lessons[Math.min(afterLessonOrder, lessons.length - 1)];

  const title = String(payload.title || `Assessment after ${lesson?.title || 'lesson'}`).slice(0, 160);
  let questions = fallbackAssessmentQuestions(course, lesson, questionCount);

  const apiKey = process.env.GROQ_API_KEY;
  if (apiKey) {
    try {
      const data = await groqChatCompletion(apiKey, {
        model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
        temperature: 0.35,
        messages: [
          {
            role: 'system',
            content: 'You write multiple-choice quizzes for home-care caregiver training. Reply with valid JSON only.',
          },
          {
            role: 'user',
            content: `Create exactly ${questionCount} multiple-choice questions as JSON:
{
  "questions": [
    { "prompt": string, "options": string[4], "correctIndex": number }
  ]
}
Course: ${course.title}
Category: ${course.category || 'Caregiver Training'}
Level: ${course.level || 'Beginner'}
Audience: ${course.targetAudience || 'Caregiver'}
Focus lesson: ${lesson?.title || 'General course review'}
Lesson description: ${String(lesson?.description || '').replace(/<[^>]+>/g, ' ').slice(0, 400)}
Key topics: ${(lesson?.keyTopics || []).join(', ') || 'general caregiving'}
Course objectives: ${(course.learningObjectives || []).slice(0, 5).join('; ') || 'none'}
Rules:
- Exactly ${questionCount} questions
- Exactly 4 options each
- correctIndex is 0-3
- Practical, professional, home-care appropriate
- No markdown`,
          },
        ],
      });
      const parsed = parseGroqJson(data?.choices?.[0]?.message?.content);
      if (Array.isArray(parsed?.questions) && parsed.questions.length) {
        questions = parsed.questions.slice(0, questionCount).map((q) => ({
          prompt: String(q.prompt || '').slice(0, 400),
          options: Array.isArray(q.options)
            ? q.options.map((o) => String(o).slice(0, 200)).slice(0, 4)
            : ['', '', '', ''],
          correctIndex: Math.max(0, Math.min(3, Number(q.correctIndex) || 0)),
        })).filter((q) => q.prompt);
        while (questions.length < questionCount) {
          questions.push(...fallbackAssessmentQuestions(course, lesson, questionCount - questions.length));
        }
        questions = questions.slice(0, questionCount);
      }
    } catch {
      // Keep fallback questions
    }
  }

  return {
    title,
    afterLessonOrder: afterLessonOrder === null
      ? (lessons.length ? lessonOrderOf(lessons[lessons.length - 1], lessons.length - 1) : 0)
      : afterLessonOrder,
    questions,
    questionCount: questions.length,
    generatedWithAi: Boolean(apiKey),
  };
};

const publishCourse = async (req, courseId) => updateCourse(req, courseId, { status: 'Published' });

const removeCourse = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOneAndDelete({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  await Model.LmsEnrollmentModel.deleteMany({ agencyId, courseId });
  await Model.LmsCertificateModel.deleteMany({ agencyId, courseId });
  return { id: String(courseId) };
};

const listCourseReviews = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId }).lean();
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }

  const rows = await Model.LmsEnrollmentModel.find({
    agencyId,
    courseId,
    ratingStars: { $gte: 1, $lte: 5 },
  })
    .populate('accountId', 'fullName email')
    .sort({ ratedAt: -1, updatedAt: -1 })
    .lean();

  return {
    course: {
      id: String(course._id),
      title: course.title || '',
      rating: {
        average: Number(course.rating?.average) || 0,
        count: Number(course.rating?.count) || 0,
      },
    },
    items: rows.map((row) => {
      const account = row.accountId || {};
      return {
        id: String(row._id),
        enrollmentId: String(row._id),
        accountId: String(account._id || row.accountId || ''),
        caregiverName: account.fullName || 'Caregiver',
        caregiverEmail: account.email || '',
        stars: Number(row.ratingStars) || 0,
        comment: String(row.ratingComment || '').trim(),
        ratedAt: row.ratedAt || row.updatedAt || null,
      };
    }),
  };
};

const removeCourseReview = async (req, courseId, enrollmentId) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId }).select('_id').lean();
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }

  const enrollment = await Model.LmsEnrollmentModel.findOne({
    _id: enrollmentId,
    agencyId,
    courseId,
  });
  if (!enrollment) {
    const err = new Error('Review not found');
    err.statusCode = 404;
    throw err;
  }
  if (!enrollment.ratingStars) {
    const err = new Error('This enrollment has no review to remove');
    err.statusCode = 400;
    throw err;
  }

  enrollment.ratingStars = null;
  enrollment.ratingComment = '';
  enrollment.ratedAt = null;
  await enrollment.save();
  await recalculateCourseRating(courseId);
  return listCourseReviews(req, courseId);
};

const listEnrollments = async (req, courseId, query = {}) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId }).lean();
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }

  const filter = { agencyId, courseId };
  if (query.status === 'Completed') filter.status = 'Completed';
  if (query.status === 'InProgress') filter.status = { $in: ['NotStarted', 'InProgress'] };

  const rows = await Model.LmsEnrollmentModel.find(filter)
    .populate('accountId', 'fullName email role status')
    .sort({ updatedAt: -1 })
    .lean();

  const certs = await Model.LmsCertificateModel.find({ agencyId, courseId }).lean();
  const certByAccount = new Map(certs.map((c) => [String(c.accountId), c]));

  const items = rows.map((row) => {
    const formatted = formatEnrollment(row, course, agency);
    const account = row.accountId || {};
    const certDoc = certByAccount.get(String(account._id || row.accountId)) || null;
    formatted.candidateName = account.fullName || '—';
    formatted.candidateEmail = account.email || '';
    formatted.role = account.role || 'CAREGIVER';
    formatted.certificate = certDoc ? formatCertificate(certDoc) : null;
    formatted.certificateStatus = resolveCertificateStatus(course, row, certDoc);
    return formatted;
  });

  const total = items.length;
  const completed = items.filter((i) => i.status === 'Completed').length;
  const inProgress = items.filter((i) => i.status !== 'Completed').length;
  const certificatesIssued = certs.filter((c) => c.status === 'Issued').length;
  const certificatesPending = certs.filter((c) => c.status === 'Pending').length;

  return {
    course: formatCourse(course, agency),
    stats: {
      totalEnrolled: total,
      completed,
      inProgress,
      certificatesIssued,
      certificatesPending,
      completionRate: total ? Math.round((completed / total) * 1000) / 10 : 0,
    },
    items,
  };
};

const enrollCaregivers = async (req, courseId, accountIds = [], options = {}) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  if (course.status !== 'Published') {
    const err = new Error('Publish the course before enrolling caregivers');
    err.statusCode = 400;
    throw err;
  }

  const ids = [...new Set((accountIds || []).map((id) => String(id)).filter(Boolean))];
  if (!ids.length) {
    const err = new Error('Select at least one caregiver');
    err.statusCode = 400;
    throw err;
  }

  const caregivers = await Model.AgencyAccountModel.find({
    _id: { $in: ids },
    agencyId,
    role: 'CAREGIVER',
  }).select('_id');

  const isPaid = Boolean(course.pricing?.isPaid) && Number(course.pricing?.amount) > 0;
  const waivePayment = Boolean(options.waivePayment);
  let accessType = 'Free';
  let paymentStatus = 'NotRequired';
  if (isPaid) {
    if (waivePayment) {
      accessType = 'Comp';
      paymentStatus = 'Waived';
    } else {
      accessType = 'Paid';
      paymentStatus = 'Pending';
    }
  }

  const ops = caregivers.map((cg) => ({
    updateOne: {
      filter: { agencyId, courseId, accountId: cg._id },
      update: {
        $setOnInsert: {
          agencyId,
          courseId,
          accountId: cg._id,
          enrolledBy: account?._id || account?.id || null,
          status: 'NotStarted',
          progressPercent: 0,
          accessType,
          paymentStatus,
          currency: course.pricing?.currency || 'usd',
        },
      },
      upsert: true,
    },
  }));

  let newlyEnrolledIds = [];
  if (ops.length) {
    const existing = await Model.LmsEnrollmentModel.find({
      agencyId,
      courseId,
      accountId: { $in: caregivers.map((cg) => cg._id) },
    }).select('accountId').lean();
    const already = new Set(existing.map((row) => String(row.accountId)));
    newlyEnrolledIds = caregivers
      .map((cg) => cg._id)
      .filter((id) => !already.has(String(id)));
    await Model.LmsEnrollmentModel.bulkWrite(ops);
  }

  if (newlyEnrolledIds.length) {
    emitLmsEnrollmentNotifications({
      agencyId,
      course,
      caregiverIds: newlyEnrolledIds,
      enrolledByName: account?.fullName || 'your agency',
    });
  }

  return listEnrollments(req, courseId);
};

const signCertificate = async (req, courseId, payload = {}) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const { enrollmentId, signatureDataUrl, signedByName } = payload;
  if (!enrollmentId) {
    const err = new Error('Enrollment is required');
    err.statusCode = 400;
    throw err;
  }

  const enrollment = await Model.LmsEnrollmentModel.findOne({ _id: enrollmentId, agencyId, courseId })
    .populate('accountId', 'fullName employeeId userId');
  if (!enrollment) {
    const err = new Error('Enrollment not found');
    err.statusCode = 404;
    throw err;
  }

  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }

  const assessments = getCourseAssessments(course);
  const assessmentNeeded = course.assessmentRequired !== false && assessments.length > 0;
  if (assessmentNeeded && !allAssessmentsPassed(course, enrollment)) {
    const err = new Error('Caregiver has not passed every assessment yet');
    err.statusCode = 400;
    throw err;
  }
  if (enrollment.status !== 'Completed') {
    const err = new Error('Caregiver must complete the course before a certificate can be issued');
    err.statusCode = 400;
    throw err;
  }

  const recipient = buildRecipientFields(enrollment.accountId || {}, course);
  let cert = await Model.LmsCertificateModel.findOne({ enrollmentId: enrollment._id });
  if (!cert) {
    const err = new Error('Caregiver must apply for a certificate before it can be issued');
    err.statusCode = 400;
    throw err;
  }

  const template = course.certificateTemplate || {};
  const templateSignature = template.signatureDataUrl
    || (template.signatureImagePath ? functions.buildUploadUrl(template.signatureImagePath) : '')
    || '';
  const existingSignature = String(cert.signatureDataUrl || '').trim();
  const existingIsBlank = !existingSignature
    || (existingSignature.startsWith('data:image') && existingSignature.length < 4000);
  // Always prefer the course template signature when present.
  const nextSignature = templateSignature || signatureDataUrl || (!existingIsBlank ? existingSignature : '') || '';
  const nextSigner = template.signerName
    || signedByName
    || account?.fullName
    || cert.signedByName
    || 'Agency Administrator';
  const alreadyIssued = cert.status === 'Issued' && Boolean(cert.signedAt);
  const missingSignature = existingIsBlank;
  const allowReissue = Boolean(payload.reissue) || missingSignature;

  // Already issued with a signature — only update when explicitly reissuing.
  if (alreadyIssued && !allowReissue) {
    return formatCertificate(cert);
  }
  if (!nextSignature) {
    const err = new Error('No signature available. Save one on the course certificate designer first.');
    err.statusCode = 400;
    throw err;
  }

  Object.assign(cert, recipient);
  cert.signatureDataUrl = nextSignature;
  cert.signedByName = nextSigner;
  cert.signedAt = new Date();
  cert.issuedAt = cert.issuedAt || new Date();
  cert.status = 'Issued';
  await cert.save();

  const caregiverId = enrollment.accountId?._id || enrollment.accountId;
  emitLmsCertificateIssuedNotification({
    agencyId,
    course,
    caregiverId,
    certificateId: cert._id,
    certificateCode: cert.certificateCode || '',
    reissued: alreadyIssued && allowReissue,
  });

  return formatCertificate(cert);
};

const createPendingCertificate = async ({
  agencyId,
  course,
  enrollment,
  account,
  accountId,
}) => {
  if (course.certificateTemplate && course.certificateTemplate.enabled === false) {
    return null;
  }
  let cert = await Model.LmsCertificateModel.findOne({ enrollmentId: enrollment._id });
  if (cert) return cert;

  const accountDoc = await Model.AgencyAccountModel.findById(accountId)
    .select('fullName employeeId userId');
  const recipient = buildRecipientFields(accountDoc || account, course);

  cert = await Model.LmsCertificateModel.create({
    agencyId,
    courseId: course._id,
    enrollmentId: enrollment._id,
    accountId,
    ...recipient,
    certificateCode: `CTQ-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    appliedAt: new Date(),
    issuedAt: null,
    status: 'Pending',
    signedByName: '',
    signedAt: null,
  });
  return cert;
};

/** Caregiver applies for certificate — creates a Pending request for agency approval. */
const applyForCertificate = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;

  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId, status: 'Published' });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  if (course.certificateTemplate && course.certificateTemplate.enabled === false) {
    const err = new Error('Certificates are not enabled for this course');
    err.statusCode = 400;
    throw err;
  }

  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (!enrollment) {
    const err = new Error('You are not enrolled in this course');
    err.statusCode = 403;
    throw err;
  }
  assertEnrollmentPaid(enrollment);

  const assessments = getCourseAssessments(course);
  const assessmentNeeded = course.assessmentRequired !== false && assessments.length > 0;
  if (enrollment.status !== 'Completed') {
    const err = new Error('Complete all lessons before applying for a certificate');
    err.statusCode = 400;
    throw err;
  }
  if (assessmentNeeded && !allAssessmentsPassed(course, enrollment)) {
    const err = new Error('Pass every assessment before applying for a certificate');
    err.statusCode = 400;
    throw err;
  }

  let cert = await Model.LmsCertificateModel.findOne({ enrollmentId: enrollment._id });
  if (cert) {
    return {
      ...formatCertificate(cert),
      message: cert.status === 'Pending'
        ? 'Certificate approval pending. Track status under Certificates.'
        : 'Your certificate has already been issued.',
    };
  }

  cert = await createPendingCertificate({
    agencyId,
    course,
    enrollment,
    account,
    accountId,
  });

  if (cert) {
    emitLmsCertificateRequestedNotification({
      agencyId,
      course,
      caregiverId: accountId,
      caregiverName: account?.fullName || '',
      certificateId: cert._id,
    });
  }

  return {
    ...formatCertificate(cert),
    message: 'Application submitted. Check the Certificates section for updates after your agency reviews.',
  };
};

/** Caregiver: my enrolled courses */
const listMyCourses = async (req) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;

  const enrollments = await Model.LmsEnrollmentModel.find({ agencyId, accountId })
    .sort({ updatedAt: -1 })
    .lean();
  const courseIds = enrollments.map((e) => e.courseId);
  const enrollmentIds = enrollments.map((e) => e._id);
  const courses = await Model.LmsCourseModel.find({
    _id: { $in: courseIds },
    agencyId,
    status: 'Published',
  }).lean();
  const certs = await Model.LmsCertificateModel.find({
    agencyId,
    enrollmentId: { $in: enrollmentIds },
  }).lean();
  const courseMap = new Map(courses.map((c) => [String(c._id), c]));
  const certByEnrollment = new Map(certs.map((c) => [String(c.enrollmentId), c]));

  return enrollments
    .map((row) => {
      const course = courseMap.get(String(row.courseId));
      if (!course) return null;
      const formatted = formatEnrollment(row, course, agency, { forCaregiver: true });
      const cert = certByEnrollment.get(String(row._id));
      formatted.certificate = cert ? formatCertificate(cert) : null;
      formatted.certificateStatus = resolveCertificateStatus(course, row, cert);
      return formatted;
    })
    .filter(Boolean);
};

/** Caregiver: browse all published agency courses (Udemy-style catalog). */
const listCatalog = async (req, query = {}) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;

  const filter = { agencyId, status: 'Published' };
  if (query.category && query.category !== 'All') filter.category = String(query.category);
  if (query.level && query.level !== 'All') filter.level = String(query.level);
  if (query.price === 'Free') filter['pricing.isPaid'] = { $ne: true };
  if (query.price === 'Paid') filter['pricing.isPaid'] = true;
  if (query.search) {
    const rx = new RegExp(String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ title: rx }, { description: rx }, { category: rx }];
  }

  const sort = String(query.sort || 'newest');
  let sortSpec = { publishedAt: -1, updatedAt: -1 };
  if (sort === 'rating') sortSpec = { 'rating.average': -1, 'rating.count': -1 };
  if (sort === 'price_asc') sortSpec = { 'pricing.amount': 1, title: 1 };
  if (sort === 'price_desc') sortSpec = { 'pricing.amount': -1, title: 1 };
  if (sort === 'title') sortSpec = { title: 1 };

  const courses = await Model.LmsCourseModel.find(filter).sort(sortSpec).lean();
  const enrollments = await Model.LmsEnrollmentModel.find({ agencyId, accountId }).lean();
  const enrollByCourse = new Map(enrollments.map((e) => [String(e.courseId), e]));

  const categories = [...new Set(
    (await Model.LmsCourseModel.find({ agencyId, status: 'Published' }).distinct('category'))
      .map((c) => String(c || '').trim())
      .filter(Boolean),
  )].sort();

  const items = courses.map((course) => {
    const formatted = formatCourse(course, agency);
    const enrollment = enrollByCourse.get(String(course._id));
    formatted.enrolled = Boolean(enrollment);
    formatted.enrollment = enrollment ? formatEnrollment(enrollment, course, agency) : null;
    // Lighter payload for catalog cards
    delete formatted.lessons;
    delete formatted.assessment;
    return formatted;
  });

  return {
    items,
    filters: {
      categories,
      levels: ['Beginner', 'Intermediate', 'Advanced'],
      priceOptions: ['All', 'Free', 'Paid'],
      sortOptions: [
        { value: 'newest', label: 'Newest' },
        { value: 'rating', label: 'Highest rated' },
        { value: 'price_asc', label: 'Price: low to high' },
        { value: 'price_desc', label: 'Price: high to low' },
        { value: 'title', label: 'Title A–Z' },
      ],
    },
    stats: {
      total: items.length,
      free: items.filter((c) => !c.pricing?.isPaid).length,
      paid: items.filter((c) => c.pricing?.isPaid).length,
      enrolled: items.filter((c) => c.enrolled).length,
    },
  };
};

/** Caregiver self-enrolls in a published course (free unlocks immediately; paid requires payment). */
const selfEnroll = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;

  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId, status: 'Published' });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }

  let enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (enrollment) {
    return {
      enrollment: formatEnrollment(enrollment, course, agency),
      course: formatCourse(course, agency),
      alreadyEnrolled: true,
    };
  }

  const isPaid = Boolean(course.pricing?.isPaid) && Number(course.pricing?.amount) > 0;
  enrollment = await Model.LmsEnrollmentModel.create({
    agencyId,
    courseId,
    accountId,
    enrolledBy: accountId,
    status: 'NotStarted',
    progressPercent: 0,
    accessType: isPaid ? 'Paid' : 'Free',
    paymentStatus: isPaid ? 'Pending' : 'NotRequired',
    currency: course.pricing?.currency || 'usd',
  });

  emitLmsEnrollmentNotifications({
    agencyId,
    course,
    caregiverIds: [accountId],
    enrolledByName: '',
  });

  return {
    enrollment: formatEnrollment(enrollment, course, agency),
    course: formatCourse(course, agency),
    alreadyEnrolled: false,
    needsPayment: isPaid,
  };
};

const getMyCourse = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;

  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId, status: 'Published' });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (!enrollment) {
    const err = new Error('You are not enrolled in this course');
    err.statusCode = 403;
    throw err;
  }

  const certificate = await Model.LmsCertificateModel.findOne({ enrollmentId: enrollment._id });
  const formattedEnrollment = formatEnrollment(enrollment, course, agency, { forCaregiver: true });
  formattedEnrollment.certificateStatus = resolveCertificateStatus(
    course,
    enrollment,
    certificate,
  );
  let formattedCourse = formatCourse(course, agency);
  if (formattedEnrollment.needsPayment) {
    const freeCount = getFreePreviewCount(course);
    formattedCourse = {
      ...formattedCourse,
      lessons: (formattedCourse.lessons || []).map((lesson, index) => {
        if (index < freeCount) {
          return { ...lesson, isFreePreview: true, locked: false };
        }
        return {
          id: lesson.id || lesson._id,
          title: lesson.title,
          durationMinutes: lesson.durationMinutes,
          order: lesson.order,
          description: lesson.description || '',
          coverImageUrl: lesson.coverImageUrl || '',
          contentHtml: '',
          videoUrl: '',
          keyTopics: [],
          learningObjectives: [],
          resources: [],
          isFreePreview: false,
          locked: true,
        };
      }),
      // Keep pathway assessment titles in the outline; hide questions until unlocked.
      assessment: { questions: [] },
      assessments: (formattedCourse.assessments || []).map((row) => ({
        id: row.id,
        title: row.title,
        afterLessonOrder: row.afterLessonOrder,
        questionCount: row.questionCount,
        passScore: row.passScore,
        questions: [],
        passed: false,
      })),
    };
  } else {
    formattedCourse = {
      ...formattedCourse,
      lessons: (formattedCourse.lessons || []).map((lesson, index) => ({
        ...lesson,
        locked: isLessonLocked(course, enrollment, index),
      })),
      assessments: (formattedCourse.assessments || []).map((row) => ({
        ...row,
        passed: isAssessmentPassed(enrollment, row),
        unlocked: isAssessmentUnlockedForEnrollment(course, enrollment, row),
      })),
    };
  }

  const pending = getPendingAssessment(course, enrollment);
  formattedEnrollment.pendingAssessmentId = pending ? assessmentKey(pending) : '';

  return {
    course: formattedCourse,
    enrollment: formattedEnrollment,
    certificate: certificate ? formatCertificate(certificate) : null,
    pendingAssessmentId: pending ? assessmentKey(pending) : '',
  };
};

/** Caregiver course overview (view before buy / enroll) — no enrollment required. */
const getCourseOverview = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  const agency = await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;

  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId, status: 'Published' });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }

  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  const formatted = formatCourse(course, agency);
  const freeCount = getFreePreviewCount(course);
  const assessments = getCourseAssessments(course);
  const formattedLessons = new Map(
    (formatted.lessons || []).map((lesson) => [String(lesson.id || lesson._id || ''), lesson]),
  );
  const curriculum = [];
  sortedLessons(course).forEach((lesson, index) => {
    const order = Number.isFinite(Number(lesson.order)) ? Number(lesson.order) : index;
    const formattedLesson = formattedLessons.get(String(lesson._id)) || {};
    curriculum.push({
      type: 'lesson',
      id: String(lesson._id),
      title: lesson.title,
      description: lesson.description || '',
      durationMinutes: lesson.durationMinutes || 10,
      coverImageUrl: formattedLesson.coverImageUrl || '',
      order,
      isFreePreview: !formatted.pricing.isPaid || index < freeCount,
    });
    assessments
      .filter((assessment) => Number(assessment.afterLessonOrder) === order)
      .forEach((assessment) => {
        curriculum.push({
          type: 'assessment',
          id: assessmentKey(assessment),
          title: assessment.title || 'Assessment',
          afterLessonOrder: Number(assessment.afterLessonOrder),
          questionCount: (assessment.questions || []).length,
          passScore: passScoreForAssessment(course, assessment),
        });
      });
  });

  return {
    course: {
      ...formatted,
      lessons: undefined,
      // Keep assessment metadata for the overview UI; hide question answers.
      assessment: undefined,
      assessments: (formatted.assessments || []).map((row) => ({
        id: row.id,
        title: row.title,
        afterLessonOrder: row.afterLessonOrder,
        questionCount: row.questionCount,
        passScore: passScoreForAssessment(course, row),
      })),
      curriculum,
      freePreviewLessons: formatted.pricing.freePreviewLessons,
    },
    enrollment: enrollment ? formatEnrollment(enrollment, course, agency) : null,
    enrolled: Boolean(enrollment),
  };
};

const createCoursePaymentIntent = async (req, courseId) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;

  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId, status: 'Published' });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  const isPaid = Boolean(course.pricing?.isPaid) && Number(course.pricing?.amount) > 0;
  if (!isPaid) {
    const err = new Error('This course is free — no payment is required');
    err.statusCode = 400;
    throw err;
  }

  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (!enrollment) {
    const err = new Error('You are not enrolled in this course');
    err.statusCode = 403;
    throw err;
  }
  if (enrollment.paymentStatus === 'Paid' || enrollment.paymentStatus === 'Waived' || enrollment.paymentStatus === 'NotRequired') {
    return {
      alreadyPaid: true,
      clientSecret: null,
      paymentIntentId: enrollment.paymentIntentId || null,
      amount: course.pricing.amount,
      currency: course.pricing.currency || 'usd',
    };
  }
  if (!isStripeConfigured()) {
    const err = new Error('Stripe is not configured. Set STRIPE_SECRET_KEY in the API environment.');
    err.statusCode = 503;
    throw err;
  }

  // Direct charge on the agency Express account — Caretraqer takes $0 application fee.
  const payoutAccount = await AgencyStripeConnectService.requireLmsPayoutAccount(agencyId);
  const amountCents = dollarsToCents(course.pricing.amount);
  const stripe = getStripe();
  const connectOpts = { stripeAccount: payoutAccount.accountId };

  // Reuse an existing intent when possible (avoids double-charge after a failed confirm).
  if (enrollment.paymentIntentId) {
    try {
      const existing = await stripe.paymentIntents.retrieve(
        enrollment.paymentIntentId,
        {},
        connectOpts,
      );
      if (existing.status === 'succeeded') {
        enrollment.paymentStatus = 'Paid';
        enrollment.accessType = 'Paid';
        enrollment.amountPaid = (Number(existing.amount) || 0) / 100;
        enrollment.currency = existing.currency || enrollment.currency || 'usd';
        enrollment.paidAt = new Date();
        await enrollment.save();
        return {
          alreadyPaid: true,
          clientSecret: null,
          paymentIntentId: existing.id,
          amount: course.pricing.amount,
          currency: course.pricing.currency || 'usd',
          courseTitle: course.title,
          stripeAccountId: payoutAccount.accountId,
        };
      }
      if (
        ['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(existing.status)
        && Number(existing.amount) === amountCents
      ) {
        return {
          alreadyPaid: false,
          clientSecret: existing.client_secret,
          paymentIntentId: existing.id,
          amount: course.pricing.amount,
          currency: course.pricing.currency || 'usd',
          courseTitle: course.title,
          stripeAccountId: payoutAccount.accountId,
        };
      }
    } catch {
      // Intent missing or on wrong account — create a fresh one below.
    }
  }

  const intent = await stripe.paymentIntents.create({
    amount: amountCents,
    currency: String(course.pricing.currency || 'usd').toLowerCase(),
    automatic_payment_methods: { enabled: true },
    metadata: {
      type: 'lms_course',
      agencyId: String(agencyId),
      courseId: String(courseId),
      enrollmentId: String(enrollment._id),
      accountId: String(accountId),
      stripeConnectAccountId: payoutAccount.accountId,
    },
    description: `LMS course: ${course.title}`,
  }, connectOpts);

  enrollment.paymentIntentId = intent.id;
  enrollment.currency = course.pricing.currency || 'usd';
  await enrollment.save();

  return {
    alreadyPaid: false,
    clientSecret: intent.client_secret,
    paymentIntentId: intent.id,
    amount: course.pricing.amount,
    currency: course.pricing.currency || 'usd',
    courseTitle: course.title,
    stripeAccountId: payoutAccount.accountId,
  };
};

const confirmCoursePayment = async (req, courseId, payload = {}) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;
  const paymentIntentId = String(payload.paymentIntentId || '').trim();
  if (!paymentIntentId) {
    const err = new Error('Payment intent is required');
    err.statusCode = 400;
    throw err;
  }
  if (!isStripeConfigured()) {
    const err = new Error('Stripe is not configured');
    err.statusCode = 503;
    throw err;
  }

  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (!enrollment) {
    const err = new Error('You are not enrolled in this course');
    err.statusCode = 403;
    throw err;
  }

  const payoutAccount = await AgencyStripeConnectService.requireLmsPayoutAccount(agencyId);
  const stripe = getStripe();
  // stripe-node v23+: retrieve(id, params, options) — stripeAccount belongs in options only
  const intent = await stripe.paymentIntents.retrieve(
    paymentIntentId,
    {},
    { stripeAccount: payoutAccount.accountId },
  );
  if (intent.status !== 'succeeded') {
    const err = new Error(`Payment incomplete (status: ${intent.status})`);
    err.statusCode = 400;
    throw err;
  }
  if (String(intent.metadata?.enrollmentId || '') !== String(enrollment._id)
    && String(intent.metadata?.accountId || '') !== String(accountId)) {
    const err = new Error('Payment does not match this enrollment');
    err.statusCode = 400;
    throw err;
  }
  if (
    intent.metadata?.stripeConnectAccountId
    && String(intent.metadata.stripeConnectAccountId) !== String(payoutAccount.accountId)
  ) {
    const err = new Error('Payment does not match this agency Stripe account');
    err.statusCode = 400;
    throw err;
  }

  enrollment.paymentStatus = 'Paid';
  enrollment.accessType = 'Paid';
  enrollment.paymentIntentId = intent.id;
  enrollment.amountPaid = (Number(intent.amount) || 0) / 100;
  enrollment.currency = intent.currency || enrollment.currency || 'usd';
  enrollment.paidAt = new Date();
  await enrollment.save();

  return getMyCourse(req, courseId);
};

const rateCourse = async (req, courseId, payload = {}) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;
  const stars = Number(payload.stars);
  if (!Number.isFinite(stars) || stars < 1 || stars > 5) {
    const err = new Error('Rating must be between 1 and 5 stars');
    err.statusCode = 400;
    throw err;
  }

  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (!enrollment) {
    const err = new Error('You are not enrolled in this course');
    err.statusCode = 403;
    throw err;
  }
  assertEnrollmentPaid(enrollment);
  if (enrollment.status !== 'Completed') {
    const err = new Error('Complete the course before rating it');
    err.statusCode = 400;
    throw err;
  }
  if (enrollment.ratingStars || enrollment.ratedAt) {
    const err = new Error('You already rated this course. Ratings cannot be changed.');
    err.statusCode = 400;
    throw err;
  }

  enrollment.ratingStars = Math.round(stars);
  enrollment.ratingComment = String(payload.comment || '').trim().slice(0, 500);
  enrollment.ratedAt = new Date();
  await enrollment.save();
  await recalculateCourseRating(courseId);

  return getMyCourse(req, courseId);
};

const completeLesson = async (req, courseId, lessonId) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;

  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId, status: 'Published' });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  const lesson = (course.lessons || []).find((l) => String(l._id) === String(lessonId));
  if (!lesson) {
    const err = new Error('Lesson not found');
    err.statusCode = 404;
    throw err;
  }

  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (!enrollment) {
    const err = new Error('You are not enrolled in this course');
    err.statusCode = 403;
    throw err;
  }
  assertLessonAccess(course, enrollment, lessonId);

  const lessons = sortedLessons(course);
  const lessonIndex = lessons.findIndex((l) => String(l._id) === String(lessonId));
  if (lessonIndex >= 0 && isLessonLocked(course, enrollment, lessonIndex)) {
    const err = new Error(
      isLessonLockedByAssessment(course, enrollment, lessonIndex)
        ? 'Pass the previous assessment before continuing this lesson'
        : 'Complete the previous lesson before continuing',
    );
    err.statusCode = 403;
    throw err;
  }

  const completed = new Set((enrollment.completedLessonIds || []).map((id) => String(id)));
  const alreadyDone = completed.has(String(lessonId));
  completed.add(String(lessonId));
  enrollment.completedLessonIds = [...completed];
  enrollment.currentLessonId = lessonId;
  enrollment.startedAt = enrollment.startedAt || new Date();
  const total = lessons.length || 1;
  const allLessonsDone = completed.size >= total;
  const assessments = getCourseAssessments(course);
  const assessmentNeeded = course.assessmentRequired !== false && assessments.length > 0;
  const hasFullAccess = !enrollmentNeedsPayment(enrollment);
  const assessmentsOk = !assessmentNeeded || allAssessmentsPassed(course, enrollment);

  if (allLessonsDone && assessmentsOk && hasFullAccess) {
    enrollment.status = 'Completed';
    enrollment.progressPercent = 100;
    enrollment.completedAt = enrollment.completedAt || new Date();
    if (!assessmentNeeded) {
      enrollment.quizPassed = true;
      enrollment.quizScore = enrollment.quizScore || 100;
    }
  } else {
    enrollment.status = enrollment.status === 'Completed' ? 'Completed' : 'InProgress';
    enrollment.progressPercent = Math.min(99, Math.round((completed.size / total) * 100));
  }
  await enrollment.save();

  if (!alreadyDone) {
    emitLmsLessonCompletedNotification({
      agencyId,
      course,
      lesson,
      caregiverId: accountId,
      caregiverName: account?.fullName || '',
    });
  }

  const pending = getPendingAssessment(course, enrollment);
  const result = await getMyCourse(req, courseId);
  return {
    ...result,
    pendingAssessmentId: pending ? assessmentKey(pending) : '',
  };
};

/** Persist caregiver lesson video resume / watched state (server source of truth). */
const saveLessonVideoProgress = async (req, courseId, lessonId, payload = {}) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;

  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId, status: 'Published' });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  const lesson = (course.lessons || []).find((row) => String(row._id) === String(lessonId));
  if (!lesson) {
    const err = new Error('Lesson not found');
    err.statusCode = 404;
    throw err;
  }

  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (!enrollment) {
    const err = new Error('You are not enrolled in this course');
    err.statusCode = 403;
    throw err;
  }
  assertEnrollmentPaid(enrollment);
  assertLessonAccess(course, enrollment, lessonId);

  const lessons = sortedLessons(course);
  const lessonIndex = lessons.findIndex((row) => String(row._id) === String(lessonId));
  if (lessonIndex >= 0 && isLessonLocked(course, enrollment, lessonIndex)) {
    const err = new Error('This lesson is locked');
    err.statusCode = 403;
    throw err;
  }

  const rows = [...(enrollment.lessonVideoProgress || [])];
  const idx = rows.findIndex((row) => String(row.lessonId) === String(lessonId));
  const existing = idx >= 0 ? rows[idx] : null;
  const positionSeconds = Math.max(0, Number(payload.positionSeconds) || 0);
  const incomingMax = Math.max(0, Number(payload.maxWatchedSeconds) || 0);
  const resolvedDuration = Math.max(
    0,
    Number(payload.durationSeconds) || 0,
    Number(existing?.durationSeconds) || 0,
  );
  // Never let position / max jump past a known duration.
  const cappedPosition = resolvedDuration > 0
    ? Math.min(positionSeconds, resolvedDuration)
    : positionSeconds;
  const cappedIncomingMax = resolvedDuration > 0
    ? Math.min(Math.max(incomingMax, cappedPosition), resolvedDuration)
    : Math.max(incomingMax, cappedPosition);
  const maxWatchedSeconds = Math.max(
    Number(existing?.maxWatchedSeconds) || 0,
    cappedIncomingMax,
  );
  // Require a real duration and ~95% watched. Ignore client `watched` flag.
  const watched = resolvedDuration >= 15 && (
    maxWatchedSeconds / resolvedDuration >= 0.95
    || maxWatchedSeconds >= resolvedDuration - 2
  );

  const nextRow = {
    lessonId,
    // Store playhead (not cumulative). Cap to furthest watched.
    positionSeconds: Math.min(cappedPosition, maxWatchedSeconds),
    maxWatchedSeconds,
    durationSeconds: resolvedDuration,
    watched,
    watchedAt: watched ? (existing?.watchedAt || new Date()) : null,
    updatedAt: new Date(),
  };
  if (idx >= 0) rows[idx] = { ...existing?.toObject?.() || existing, ...nextRow };
  else rows.push(nextRow);

  enrollment.lessonVideoProgress = rows;
  enrollment.markModified('lessonVideoProgress');
  enrollment.currentLessonId = lessonId;
  enrollment.startedAt = enrollment.startedAt || new Date();
  if (enrollment.status === 'NotStarted') enrollment.status = 'InProgress';

  // Repair earlier false unlocks (watched saved before duration was known).
  if (!watched && existing?.watched) {
    enrollment.completedLessonIds = (enrollment.completedLessonIds || []).filter(
      (id) => String(id) !== String(lessonId),
    );
    if (enrollment.status === 'Completed') {
      enrollment.status = 'InProgress';
      enrollment.progressPercent = Math.min(
        99,
        Math.round(((enrollment.completedLessonIds || []).length / Math.max(1, lessons.length)) * 100),
      );
      enrollment.completedAt = null;
    }
  }

  await enrollment.save();

  // Fully watched videos complete the lesson so pathway unlocks after refresh too.
  if (watched) {
    const alreadyDone = (enrollment.completedLessonIds || []).some(
      (id) => String(id) === String(lessonId),
    );
    if (!alreadyDone) {
      return completeLesson(req, courseId, lessonId);
    }
  }

  return getMyCourse(req, courseId);
};

const submitAssessment = async (req, courseId, payload = {}) => {
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);
  const account = getAgencyAccount(req);
  const accountId = account?._id || account?.id;
  const answers = Array.isArray(payload) ? payload : (payload.answers || []);
  const requestedAssessmentId = String(
    (!Array.isArray(payload) && payload.assessmentId) || '',
  ).trim();

  const course = await Model.LmsCourseModel.findOne({ _id: courseId, agencyId, status: 'Published' });
  if (!course) {
    const err = new Error('Course not found');
    err.statusCode = 404;
    throw err;
  }
  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (!enrollment) {
    const err = new Error('You are not enrolled in this course');
    err.statusCode = 403;
    throw err;
  }
  assertEnrollmentPaid(enrollment);

  const assessments = getCourseAssessments(course);
  if (!assessments.length) {
    const err = new Error('This course has no assessments');
    err.statusCode = 400;
    throw err;
  }

  let assessment = requestedAssessmentId
    ? assessments.find((row) => assessmentKey(row) === requestedAssessmentId)
    : getPendingAssessment(course, enrollment) || assessments[assessments.length - 1];

  if (!assessment) {
    const err = new Error('Assessment not found');
    err.statusCode = 404;
    throw err;
  }

  if (isAssessmentPassed(enrollment, assessment)) {
    const err = new Error('You already passed this assessment');
    err.statusCode = 400;
    throw err;
  }

  if (!isAssessmentUnlockedForEnrollment(course, enrollment, assessment)) {
    const err = new Error(
      'Complete the previous lessons and assessments before taking this checkpoint',
    );
    err.statusCode = 400;
    throw err;
  }

  const lessons = sortedLessons(course);

  const questions = assessment.questions || [];
  const passMark = passScoreForAssessment(course, assessment);
  const key = assessmentKey(assessment);

  const normalizedAnswers = questions.map((_, i) => (
    answers[i] === undefined || answers[i] === null || answers[i] === ''
      ? -1
      : Number(answers[i])
  ));

  let correct = 0;
  questions.forEach((q, i) => {
    if (Number(normalizedAnswers[i]) === Number(q.correctIndex)) correct += 1;
  });
  const score = questions.length ? Math.round((correct / questions.length) * 100) : 100;
  const passed = score >= passMark;

  const attempts = [...(enrollment.assessmentAttempts || [])];
  let attemptAssessmentId = key && key !== 'legacy-final' && key !== 'null'
    ? key
    : (assessment._id ? String(assessment._id) : '');
  if (!attemptAssessmentId && assessments.length === 1 && assessment._id) {
    attemptAssessmentId = String(assessment._id);
  }

  const priorForAssessment = attempts.filter(
    (row) => String(row.assessmentId) === String(attemptAssessmentId),
  );
  const attemptNumber = priorForAssessment.length + 1;
  const attemptDoc = {
    assessmentId: attemptAssessmentId || undefined,
    assessmentTitle: assessment.title || 'Assessment',
    attemptNumber,
    score,
    passScore: passMark,
    passed,
    answers: normalizedAnswers,
    submittedAt: new Date(),
  };

  if (attemptDoc.assessmentId) {
    attempts.push(attemptDoc);
    enrollment.assessmentAttempts = attempts;
    enrollment.markModified('assessmentAttempts');
  }

  enrollment.quizScore = score;
  enrollment.quizPassed = passed;
  enrollment.assessmentSubmittedAt = new Date();
  enrollment.assessmentAnswers = normalizedAnswers;

  const totalLessons = lessons.length;
  const lessonsDone = totalLessons === 0
    || (enrollment.completedLessonIds || []).length >= totalLessons;
  const allPassed = allAssessmentsPassed(course, enrollment);
  let certificateAutoApplied = false;

  if (lessonsDone && allPassed) {
    enrollment.status = 'Completed';
    enrollment.progressPercent = 100;
    enrollment.completedAt = enrollment.completedAt || new Date();
  } else {
    enrollment.status = enrollment.status === 'Completed' ? 'Completed' : 'InProgress';
  }
  await enrollment.save();

  emitLmsAssessmentSubmittedNotification({
    agencyId,
    course,
    assessment,
    caregiverId: accountId,
    caregiverName: account?.fullName || '',
    score,
    passed,
    attemptNumber,
  });

  if (lessonsDone && allPassed && passed) {
    const cert = await createPendingCertificate({
      agencyId,
      course,
      enrollment,
      account,
      accountId,
    });
    certificateAutoApplied = Boolean(cert);
  }

  const result = await getMyCourse(req, courseId);
  return {
    ...result,
    assessment: {
      assessmentId: key,
      submitted: true,
      passed,
      score,
      passScore: passMark,
      attemptNumber,
      message: passed
        ? (certificateAutoApplied
          ? 'Assessment passed. Certificate request sent to your agency — track it under Certificates.'
          : 'Assessment passed. You can continue to the next lesson.')
        : `Score ${score}% — you need ${passMark}% to continue. Try again.`,
      certificateAutoApplied,
    },
  };
};

/** Agency owner: LMS course payment ledger (Stripe Connect direct charges). */
const listLmsPayments = async (req, query = {}) => {
  if (!req.agency_owner) {
    const err = new Error('Only the agency owner can view LMS payments');
    err.statusCode = 403;
    throw err;
  }
  const agencyId = getAgencyId(req);
  await requireLmsEnabled(agencyId);

  const status = String(query.status || '').trim();
  const search = String(query.search || '').trim();
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 10));

  const baseFilter = { agencyId };
  if (status === 'Paid' || status === 'Waived') {
    baseFilter.paymentStatus = status;
  } else if (status === 'Pending') {
    baseFilter.paymentStatus = 'Pending';
    baseFilter.accessType = 'Paid';
  } else {
    baseFilter.$or = [
      { paymentStatus: 'Paid' },
      { paymentStatus: 'Waived' },
      { paymentStatus: 'Pending', accessType: 'Paid' },
    ];
  }

  // Stats across all LMS payment rows (not just current page/filter status).
  const statsRows = await Model.LmsEnrollmentModel.find({
    agencyId,
    $or: [
      { paymentStatus: 'Paid' },
      { paymentStatus: 'Waived' },
      { paymentStatus: 'Pending', accessType: 'Paid' },
    ],
  }).select('paymentStatus amountPaid currency').lean();

  const paidRows = statsRows.filter((r) => r.paymentStatus === 'Paid');
  const pendingRows = statsRows.filter((r) => r.paymentStatus === 'Pending');
  const waivedRows = statsRows.filter((r) => r.paymentStatus === 'Waived');
  const paidAmount = paidRows.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0);
  const pendingAmount = 0;

  let rows = await Model.LmsEnrollmentModel.find(baseFilter)
    .sort({ paidAt: -1, updatedAt: -1 })
    .populate('accountId', 'fullName userId employeeId email')
    .populate('courseId', 'title')
    .lean();

  if (search) {
    const needle = search.toLowerCase();
    rows = rows.filter((row) => {
      const caregiver = row.accountId || {};
      const course = row.courseId || {};
      const hay = [
        row.paymentIntentId,
        row._id,
        caregiver.fullName,
        caregiver.userId,
        caregiver.email,
        caregiver.employeeId,
        course.title,
      ].map((v) => String(v || '').toLowerCase()).join(' ');
      return hay.includes(needle);
    });
  }

  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const pageIndex = Math.min(page, totalPages);
  const pageRows = rows.slice((pageIndex - 1) * limit, pageIndex * limit);

  const items = pageRows.map((row) => {
    const caregiver = row.accountId || {};
    const course = row.courseId || {};
    const code = row.paymentIntentId
      ? `LMS-${String(row.paymentIntentId).replace(/^pi_/, '').slice(0, 8).toUpperCase()}`
      : `LMS-${String(row._id).slice(-8).toUpperCase()}`;
    return {
      id: String(row._id),
      invoiceCode: code,
      enrollmentId: String(row._id),
      courseId: course?._id ? String(course._id) : String(row.courseId || ''),
      courseTitle: course.title || 'Course',
      caregiverId: caregiver?._id ? String(caregiver._id) : String(row.accountId || ''),
      caregiverName: caregiver.fullName || caregiver.userId || 'Caregiver',
      caregiverEmail: caregiver.email || caregiver.userId || '',
      employeeId: caregiver.employeeId || '',
      paymentStatus: row.paymentStatus || 'Pending',
      status: row.paymentStatus || 'Pending',
      accessType: row.accessType || '',
      amountPaid: Number(row.amountPaid) || 0,
      total: Number(row.amountPaid) || 0,
      currency: String(row.currency || 'usd').toLowerCase(),
      paymentIntentId: row.paymentIntentId || '',
      paidAt: row.paidAt || null,
      invoiceDate: row.paidAt || row.createdAt || null,
      enrolledAt: row.createdAt || null,
    };
  });

  let stripeConnect = null;
  try {
    stripeConnect = await AgencyStripeConnectService.getStatus(req);
  } catch {
    stripeConnect = null;
  }

  return {
    stats: {
      paidCount: paidRows.length,
      pendingCount: pendingRows.length,
      waivedCount: waivedRows.length,
      paidAmount,
      pendingAmount,
      totalCount: statsRows.length,
    },
    stripeConnect,
    items,
    page: pageIndex,
    limit,
    total,
    totalPages,
  };
};

module.exports = {
  getAgencyId,
  requireLmsEnabled,
  listCourses,
  getCourse,
  createCourse,
  updateCourse,
  publishCourse,
  removeCourse,
  listEnrollments,
  listCourseReviews,
  removeCourseReview,
  listLmsPayments,
  enrollCaregivers,
  signCertificate,
  uploadLessonCover,
  uploadLessonDocument,
  uploadCertificateTemplate,
  uploadCertificateAsset,
  getLmsBranding,
  updateLmsBranding,
  uploadLmsBrandingAsset,
  applyForCertificate,
  listMyCourses,
  listCatalog,
  selfEnroll,
  getCourseOverview,
  getMyCourse,
  completeLesson,
  saveLessonVideoProgress,
  submitAssessment,
  createCoursePaymentIntent,
  confirmCoursePayment,
  rateCourse,
  generateAiDraft,
  generateLessonContent,
  generateAssessmentQuestions,
  formatDuration,
};
