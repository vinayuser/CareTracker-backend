const mongoose = require('mongoose');

const LmsCertificateSchema = new mongoose.Schema(
  {
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'LmsCourse', required: true, index: true },
    enrollmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'LmsEnrollment', required: true, index: true },
    accountId: { type: mongoose.Schema.Types.ObjectId, ref: 'AgencyAccount', required: true, index: true },
    recipientName: { type: String, required: true },
    recipientInitials: { type: String, default: '' },
    employeeId: { type: String, default: '' },
    courseTitle: { type: String, required: true },
    certificateTitle: { type: String, default: 'Certificate of Completion' },
    certificateCode: { type: String, required: true, unique: true },
    /** Set when agency issues/approves the certificate. */
    issuedAt: { type: Date, default: null },
    appliedAt: { type: Date, default: null },
    durationLabel: { type: String, default: '' },
    templatePdfPath: { type: String, default: '' },
    templatePdfUrl: { type: String, default: '' },
    status: {
      type: String,
      enum: ['Pending', 'Issued'],
      default: 'Pending',
    },
    signatureDataUrl: { type: String, default: '' },
    signedByName: { type: String, default: '' },
    signedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

LmsCertificateSchema.index({ agencyId: 1, courseId: 1, issuedAt: -1 });

module.exports = mongoose.model('LmsCertificate', LmsCertificateSchema);
