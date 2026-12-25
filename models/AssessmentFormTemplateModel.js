const mongoose = require('mongoose');

const AssessmentFormTemplateSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, trim: true, index: true },
    title: { type: String, required: true, trim: true },
    short: { type: String, default: '', trim: true },
    description: { type: String, default: '', trim: true },
    kind: { type: String, enum: ['builtin', 'custom'], default: 'builtin', index: true },
    locked: { type: Boolean, default: false },
    status: { type: String, enum: ['Active', 'Disabled', 'Draft'], default: 'Active', index: true },
    isDefault: { type: Boolean, default: true, index: true },
    assignedAgencyIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Agency', index: true }],
    sortOrder: { type: Number, default: 100 },
    version: { type: Number, default: 1 },
    formSchema: { type: mongoose.Schema.Types.Mixed, default: null },
    sourceFile: { type: mongoose.Schema.Types.Mixed, default: null },
    createdByAdminId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    updatedByAdminId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  },
  { timestamps: true },
);

AssessmentFormTemplateSchema.index({ sortOrder: 1, code: 1 });

module.exports = mongoose.model('AssessmentFormTemplate', AssessmentFormTemplateSchema);
