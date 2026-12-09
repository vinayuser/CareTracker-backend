const mongoose = require('mongoose');

const LmsEnrollmentSchema = new mongoose.Schema(
  {
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'LmsCourse', required: true, index: true },
    accountId: { type: mongoose.Schema.Types.ObjectId, ref: 'AgencyAccount', required: true, index: true },
    status: {
      type: String,
      enum: ['NotStarted', 'InProgress', 'Completed'],
      default: 'NotStarted',
    },
    progressPercent: { type: Number, default: 0, min: 0, max: 100 },
    completedLessonIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    currentLessonId: { type: mongoose.Schema.Types.ObjectId, default: null },
    /** Per-lesson video watch progress (server source of truth for resume / unlock). */
    lessonVideoProgress: {
      type: [{
        lessonId: { type: mongoose.Schema.Types.ObjectId, required: true },
        positionSeconds: { type: Number, default: 0, min: 0 },
        maxWatchedSeconds: { type: Number, default: 0, min: 0 },
        durationSeconds: { type: Number, default: 0, min: 0 },
        watched: { type: Boolean, default: false },
        watchedAt: { type: Date, default: null },
        updatedAt: { type: Date, default: Date.now },
      }],
      default: [],
    },
    quizScore: { type: Number, default: null },
    quizPassed: { type: Boolean, default: false },
    /** Legacy single-assessment fields — mirrored from the latest / final attempt. */
    assessmentSubmittedAt: { type: Date, default: null },
    assessmentAnswers: { type: [Number], default: [] },
    /**
     * Full assessment submission history (every attempt kept for tracking).
     * Pass gating uses any passed attempt for that assessmentId.
     */
    assessmentAttempts: {
      type: [{
        assessmentId: { type: mongoose.Schema.Types.ObjectId, required: true },
        assessmentTitle: { type: String, default: '' },
        attemptNumber: { type: Number, default: 1 },
        score: { type: Number, default: null },
        passScore: { type: Number, default: null },
        passed: { type: Boolean, default: false },
        answers: { type: [Number], default: [] },
        submittedAt: { type: Date, default: null },
      }],
      default: [],
    },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    enrolledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'AgencyAccount', default: null },
    /** Free | Paid | Comp (agency waived fee for this caregiver) */
    accessType: {
      type: String,
      enum: ['Free', 'Paid', 'Comp'],
      default: 'Free',
    },
    paymentStatus: {
      type: String,
      enum: ['NotRequired', 'Pending', 'Paid', 'Waived'],
      default: 'NotRequired',
    },
    paymentIntentId: { type: String, default: '' },
    amountPaid: { type: Number, default: 0 },
    currency: { type: String, default: 'usd' },
    paidAt: { type: Date, default: null },
    ratingStars: { type: Number, default: null, min: 1, max: 5 },
    ratingComment: { type: String, default: '' },
    ratedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

LmsEnrollmentSchema.index({ agencyId: 1, courseId: 1, accountId: 1 }, { unique: true });

module.exports = mongoose.model('LmsEnrollment', LmsEnrollmentSchema);
