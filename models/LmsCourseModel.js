const mongoose = require('mongoose');

const ResourceSchema = new mongoose.Schema(
  {
    name: { type: String, default: '' },
    url: { type: String, default: '' },
    type: { type: String, enum: ['pdf', 'link', 'doc', 'other'], default: 'link' },
  },
  { _id: true },
);

const LessonSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    description: { type: String, default: '' },
    durationMinutes: { type: Number, default: 10 },
    contentHtml: { type: String, default: '' },
    videoUrl: { type: String, default: '' },
    coverImageUrl: { type: String, default: '' },
    keyTopics: { type: [String], default: [] },
    learningObjectives: { type: [String], default: [] },
    resources: { type: [ResourceSchema], default: [] },
    order: { type: Number, default: 0 },
  },
  { _id: true },
);

const QuizQuestionSchema = new mongoose.Schema(
  {
    prompt: { type: String, required: true },
    options: { type: [String], default: [] },
    correctIndex: { type: Number, default: 0 },
  },
  { _id: true },
);

/** Checkpoint quiz placed after a specific lesson (by lesson.order). */
const CourseAssessmentSchema = new mongoose.Schema(
  {
    title: { type: String, default: 'Assessment' },
    /** Gate after this lesson order — next lessons stay locked until passed. */
    afterLessonOrder: { type: Number, default: 0 },
    passScore: { type: Number, default: null },
    questions: { type: [QuizQuestionSchema], default: [] },
  },
  { _id: true },
);

const LmsCourseSchema = new mongoose.Schema(
  {
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    category: { type: String, default: 'Caregiver Training' },
    level: { type: String, default: 'Beginner' },
    targetAudience: { type: String, default: 'Caregiver' },
    durationMinutes: { type: Number, default: 60 },
    learningFormat: { type: String, default: 'Mixed Learning' },
    assessmentRequired: { type: Boolean, default: true },
    passScore: { type: Number, default: 80 },
    additionalInstructions: { type: String, default: '' },
    learningObjectives: { type: [String], default: [] },
    coverImageUrl: { type: String, default: '' },
    /** Agency sets free or paid; paid courses can expose N free preview lessons before payment. */
    pricing: {
      isPaid: { type: Boolean, default: false },
      amount: { type: Number, default: 0, min: 0 },
      currency: { type: String, default: 'usd' },
      /** First N lessons (by order) caregivers can open without paying */
      freePreviewLessons: { type: Number, default: 1, min: 0 },
    },
    /** Aggregated caregiver ratings */
    rating: {
      average: { type: Number, default: 0, min: 0, max: 5 },
      count: { type: Number, default: 0, min: 0 },
    },
    status: {
      type: String,
      enum: ['Draft', 'Published', 'Archived'],
      default: 'Draft',
      index: true,
    },
    lessons: { type: [LessonSchema], default: [] },
    /** Multiple checkpoint assessments (preferred). */
    assessments: { type: [CourseAssessmentSchema], default: [] },
    /** Legacy single final assessment — kept in sync with last checkpoint when possible. */
    assessment: {
      questions: { type: [QuizQuestionSchema], default: [] },
    },
    /** Agency-designed certificate template for this course. */
    certificateTemplate: {
      enabled: { type: Boolean, default: true },
      title: { type: String, default: 'Certificate of Completion' },
      description: { type: String, default: '' },
      /** Body line between recipient name and course title */
      bodyText: {
        type: String,
        default: 'has successfully completed the training requirements for',
      },
      footerText: { type: String, default: '' },
      agencyDisplayName: { type: String, default: '' },
      /** classic | modern | elegant | navy */
      theme: { type: String, default: 'classic' },
      primaryColor: { type: String, default: '#0B6E4F' },
      accentColor: { type: String, default: '#C9A227' },
      /** parchment | white | soft-blue */
      backgroundStyle: { type: String, default: 'parchment' },
      logoPath: { type: String, default: '' },
      logoName: { type: String, default: '' },
      logoSize: { type: Number, default: 100, min: 50, max: 200 },
      watermarkPath: { type: String, default: '' },
      watermarkName: { type: String, default: '' },
      watermarkOpacity: { type: Number, default: 0.12, min: 0, max: 1 },
      watermarkSize: { type: Number, default: 100, min: 50, max: 200 },
      /** Default agency signature baked into the design */
      signatureImagePath: { type: String, default: '' },
      signatureImageName: { type: String, default: '' },
      signatureDataUrl: { type: String, default: '' },
      /** Typed signature text + cursive style id used to bake signatureDataUrl */
      signatureText: { type: String, default: '' },
      signatureStyleId: { type: String, default: 'great-vibes' },
      signerName: { type: String, default: '' },
      signerLabel: { type: String, default: 'Authorized Signature' },
      templatePdfPath: { type: String, default: '' },
      templatePdfName: { type: String, default: '' },
      includeFullName: { type: Boolean, default: true },
      includeInitials: { type: Boolean, default: true },
      includeEmployeeId: { type: Boolean, default: true },
      includeCompletionDate: { type: Boolean, default: true },
      includeCourseTitle: { type: Boolean, default: true },
      includeCertificateCode: { type: Boolean, default: true },
      requireApplication: { type: Boolean, default: true },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'AgencyAccount', default: null },
    publishedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

LmsCourseSchema.index({ agencyId: 1, status: 1, updatedAt: -1 });

module.exports = mongoose.model('LmsCourse', LmsCourseSchema);
