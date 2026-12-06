const crypto = require('crypto');
const Model = require('../../models/index');
const functions = require('../../common/functions');
const {
  getStripe,
  isConfigured: isStripeConfigured,
  dollarsToCents,
} = require('../common/stripe.service');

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

const formatLmsBranding = (agency) => {
  if (!agency) {
    return {
      agencyName: '',
      logoPath: '',
      logoName: '',
      logoUrl: '',
      watermarkPath: '',
      watermarkName: '',
      watermarkUrl: '',
      watermarkOpacity: 0.12,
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
    watermarkPath,
    watermarkName: branding.watermarkName || '',
    watermarkUrl: watermarkPath ? functions.buildUploadUrl(watermarkPath) : '',
    watermarkOpacity: Math.min(1, Math.max(0, Number(branding.watermarkOpacity) || 0.12)),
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
    watermarkPath: branding.watermarkPath,
    watermarkName: branding.watermarkName,
    watermarkUrl: branding.watermarkUrl,
    watermarkOpacity: branding.watermarkOpacity,
  };
};

const initialsFromName = (name = '') => {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
};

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
  const lessons = Array.isArray(client.lessons) ? client.lessons : [];
  client.lessons = lessons.map((lesson, index) => ({
    ...lesson,
    isFreePreview: !isPaid || index < freePreviewLessons,
  }));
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
  client.assessmentSubmitted = Boolean(doc.assessmentSubmittedAt);
  if (course) {
    const formattedCourse = formatCourse(course, agency);
    client.course = formattedCourse;
    client.freePreviewLessons = formattedCourse.pricing?.freePreviewLessons || 0;
  }
  // Caregivers never see assessment scoring — agency reviews privately.
  if (forCaregiver) {
    delete client.quizScore;
    delete client.quizPassed;
    delete client.assessmentAnswers;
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
  const assessmentNeeded = course?.assessmentRequired !== false
    && (course?.assessment?.questions || []).length > 0;
  const lessonsDone = enrollment?.status === 'Completed'
    || (
      Array.isArray(course?.lessons)
      && Array.isArray(enrollment?.completedLessonIds)
      && course.lessons.length > 0
      && enrollment.completedLessonIds.length >= course.lessons.length
    );
  const assessmentOk = !assessmentNeeded || Boolean(enrollment?.assessmentSubmittedAt);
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
    title: topics[i] || `Lesson ${i + 1}`,
    description: `Core training for ${title} — lesson ${i + 1}.`,
    durationMinutes: perLesson,
    contentHtml: `<p>Review the key practices for <strong>${topics[i] || `Lesson ${i + 1}`}</strong> and apply them during daily care.</p>`,
    videoUrl: '',
    keyTopics: [
      `${topics[i] || 'Topic'} fundamentals`,
      'Hands-on checklist',
      'Common mistakes to avoid',
    ],
    learningObjectives: [`Demonstrate understanding of ${topics[i] || `lesson ${i + 1}`}`],
    resources: [],
    order: i,
  }));

  return {
    title,
    description: payload.description
      || `Professional training course: ${title}. Designed for ${payload.targetAudience || 'caregivers'}.`,
    category: payload.category || 'Caregiver Training',
    level: payload.level || 'Beginner',
    targetAudience: payload.targetAudience || 'Caregiver',
    durationMinutes,
    learningFormat: payload.learningFormat || 'Mixed Learning',
    assessmentRequired: payload.assessmentRequired !== false,
    passScore: 80,
    additionalInstructions: payload.additionalInstructions || '',
    learningObjectives: [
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
  "lessons": [{ "title": string, "description": string, "durationMinutes": number, "keyTopics": string[3], "contentHtml": string }],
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
        contentHtml: String(lesson.contentHtml || `<p>${lesson.description || ''}</p>`).slice(0, 8000),
        videoUrl: '',
        keyTopics: Array.isArray(lesson.keyTopics)
          ? lesson.keyTopics.map((t) => String(t).slice(0, 120)).slice(0, 6)
          : [],
        learningObjectives: [],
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
  const rows = await Model.LmsCourseModel.find(filter).sort({ updatedAt: -1 }).lean();
  return rows.map((row) => formatCourse(row, agency));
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
    learningObjectives: draft.learningObjectives,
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

  const fields = [
    'title', 'description', 'category', 'level', 'targetAudience',
    'durationMinutes', 'learningFormat', 'assessmentRequired', 'passScore',
    'additionalInstructions', 'learningObjectives', 'coverImageUrl', 'lessons', 'assessment',
  ];
  fields.forEach((key) => {
    if (payload[key] !== undefined) course[key] = payload[key];
  });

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
    course.status = 'Published';
    course.publishedAt = course.publishedAt || new Date();
  } else if (payload.status === 'Draft' || payload.status === 'Archived') {
    course.status = payload.status;
  }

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
  agency.lmsBranding = {
    logoPath: prev.logoPath || '',
    logoName: prev.logoName || '',
    watermarkPath: prev.watermarkPath || '',
    watermarkName: prev.watermarkName || '',
    watermarkOpacity: Number.isFinite(opacity) ? opacity : 0.12,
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
    watermarkPath: prev.watermarkPath || '',
    watermarkName: prev.watermarkName || '',
    watermarkOpacity: Math.min(1, Math.max(0, Number(prev.watermarkOpacity) || 0.12)),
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

  if (ops.length) await Model.LmsEnrollmentModel.bulkWrite(ops);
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

  const assessmentNeeded = course.assessmentRequired !== false
    && (course.assessment?.questions || []).length > 0;
  if (assessmentNeeded && !enrollment.assessmentSubmittedAt) {
    const err = new Error('Caregiver has not submitted the assessment yet');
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
  if (cert.status === 'Issued' && cert.signedAt) {
    return formatCertificate(cert);
  }

  Object.assign(cert, recipient);
  cert.signatureDataUrl = signatureDataUrl || cert.signatureDataUrl || '';
  cert.signedByName = signedByName || account?.fullName || 'Agency Administrator';
  cert.signedAt = new Date();
  cert.issuedAt = cert.issuedAt || new Date();
  cert.status = 'Issued';
  await cert.save();
  return formatCertificate(cert);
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

  const assessmentNeeded = course.assessmentRequired !== false
    && (course.assessment?.questions || []).length > 0;
  if (enrollment.status !== 'Completed') {
    const err = new Error('Complete all lessons before applying for a certificate');
    err.statusCode = 400;
    throw err;
  }
  if (assessmentNeeded && !enrollment.assessmentSubmittedAt) {
    const err = new Error('Submit the assessment before applying for a certificate');
    err.statusCode = 400;
    throw err;
  }

  let cert = await Model.LmsCertificateModel.findOne({ enrollmentId: enrollment._id });
  if (cert) {
    return {
      ...formatCertificate(cert),
      message: cert.status === 'Pending'
        ? 'Your application is pending agency review. Check Certificates for updates.'
        : 'Your certificate has already been issued.',
    };
  }

  const accountDoc = await Model.AgencyAccountModel.findById(accountId)
    .select('fullName employeeId userId');
  const recipient = buildRecipientFields(accountDoc || account, course);

  cert = await Model.LmsCertificateModel.create({
    agencyId,
    courseId,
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
          contentHtml: '',
          videoUrl: '',
          keyTopics: [],
          learningObjectives: [],
          resources: [],
          isFreePreview: false,
          locked: true,
        };
      }),
      assessment: { questions: [] },
    };
  } else {
    formattedCourse = {
      ...formattedCourse,
      lessons: (formattedCourse.lessons || []).map((lesson) => ({
        ...lesson,
        locked: false,
      })),
    };
  }
  return {
    course: formattedCourse,
    enrollment: formattedEnrollment,
    certificate: certificate ? formatCertificate(certificate) : null,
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
  const curriculum = sortedLessons(course).map((lesson, index) => ({
    id: String(lesson._id),
    title: lesson.title,
    description: lesson.description || '',
    durationMinutes: lesson.durationMinutes || 10,
    order: lesson.order ?? index,
    isFreePreview: !formatted.pricing.isPaid || index < freeCount,
  }));

  return {
    course: {
      ...formatted,
      lessons: undefined,
      assessment: undefined,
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

  const amountCents = dollarsToCents(course.pricing.amount);
  const stripe = getStripe();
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
    },
    description: `LMS course: ${course.title}`,
  });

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

  const stripe = getStripe();
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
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

  const completed = new Set((enrollment.completedLessonIds || []).map((id) => String(id)));
  completed.add(String(lessonId));
  enrollment.completedLessonIds = [...completed];
  enrollment.currentLessonId = lessonId;
  enrollment.startedAt = enrollment.startedAt || new Date();
  const total = (course.lessons || []).length || 1;
  const allLessonsDone = completed.size >= total;
  const assessmentNeeded = course.assessmentRequired !== false
    && (course.assessment?.questions || []).length > 0;
  const hasFullAccess = !enrollmentNeedsPayment(enrollment);

  // Preview-only learners can progress free lessons but cannot complete the paid course.
  if (allLessonsDone && !assessmentNeeded && hasFullAccess) {
    enrollment.status = 'Completed';
    enrollment.progressPercent = 100;
    enrollment.completedAt = enrollment.completedAt || new Date();
    enrollment.quizPassed = true;
    enrollment.quizScore = enrollment.quizScore || 100;
  } else {
    enrollment.status = enrollment.status === 'Completed' ? 'Completed' : 'InProgress';
    enrollment.progressPercent = Math.min(99, Math.round((completed.size / total) * 100));
  }
  await enrollment.save();

  return getMyCourse(req, courseId);
};

const submitAssessment = async (req, courseId, answers = []) => {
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
  const enrollment = await Model.LmsEnrollmentModel.findOne({ agencyId, courseId, accountId });
  if (!enrollment) {
    const err = new Error('You are not enrolled in this course');
    err.statusCode = 403;
    throw err;
  }
  assertEnrollmentPaid(enrollment);

  if (enrollment.assessmentSubmittedAt) {
    const err = new Error('Assessment already submitted. Only one attempt is allowed.');
    err.statusCode = 400;
    throw err;
  }

  const questions = course.assessment?.questions || [];
  const totalLessons = (course.lessons || []).length;
  const lessonsDone = totalLessons === 0
    || (enrollment.completedLessonIds || []).length >= totalLessons;

  if (!questions.length) {
    enrollment.quizPassed = true;
    enrollment.quizScore = 100;
    enrollment.assessmentSubmittedAt = new Date();
    enrollment.assessmentAnswers = [];
    if (lessonsDone) {
      enrollment.status = 'Completed';
      enrollment.progressPercent = 100;
      enrollment.completedAt = enrollment.completedAt || new Date();
    }
    await enrollment.save();
    return {
      ...(await getMyCourse(req, courseId)),
      assessment: {
        submitted: true,
        message: 'Assessment submitted. Your agency will review your results.',
      },
    };
  }

  const normalizedAnswers = questions.map((_, i) => (
    answers[i] === undefined || answers[i] === null || answers[i] === ''
      ? -1
      : Number(answers[i])
  ));

  let correct = 0;
  questions.forEach((q, i) => {
    if (Number(normalizedAnswers[i]) === Number(q.correctIndex)) correct += 1;
  });
  const score = Math.round((correct / questions.length) * 100);
  const passed = score >= (Number(course.passScore) || 80);

  // Score is stored for agency review only — never returned to the caregiver.
  enrollment.quizScore = score;
  enrollment.quizPassed = passed;
  enrollment.assessmentSubmittedAt = new Date();
  enrollment.assessmentAnswers = normalizedAnswers;
  if (lessonsDone) {
    enrollment.status = 'Completed';
    enrollment.progressPercent = 100;
    enrollment.completedAt = enrollment.completedAt || new Date();
  }
  await enrollment.save();

  return {
    ...(await getMyCourse(req, courseId)),
    assessment: {
      submitted: true,
      message: 'Assessment submitted. Check Certificates after you apply — your agency will review and issue it.',
    },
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
  enrollCaregivers,
  signCertificate,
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
  submitAssessment,
  createCoursePaymentIntent,
  confirmCoursePayment,
  rateCourse,
  generateAiDraft,
  formatDuration,
};
