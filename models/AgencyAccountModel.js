const mongoose = require('mongoose');
const bcrypt = require('bcrypt');

const AgencyAccountSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, lowercase: true },
    password: { type: String, required: true },
    fullName: { type: String, required: true },
    email: { type: String, required: true, lowercase: true },
    role: {
      type: String,
      enum: ['AGENCY_OWNER', 'HR', 'CAREGIVER', 'CLIENT'],
      default: 'AGENCY_OWNER',
    },
    status: {
      type: String,
      enum: ['Active', 'Pending', 'Inactive'],
      default: 'Active',
    },
    jti: { type: String, default: '', index: true },
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency' },
    invitationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Invitation' },
    moduleAccess: { type: [String], default: [] },
    candidateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Candidate' },
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'Client' },
    sourceJobPostId: { type: mongoose.Schema.Types.ObjectId, ref: 'JobPost' },
    employeeId: { type: String, default: '' },
    /** Regular hours per week before overtime starts (set by agency at hire / profile). */
    regularWeeklyHours: { type: Number, default: 40 },
    /** Caregiver base hourly pay (agency payroll rate). */
    hourlyPayRate: { type: Number, default: 0 },
    /** Fixed extra dollars per overtime hour on top of hourlyPayRate (e.g. 5 = +$5/hr OT). */
    overtimeExtraPerHour: { type: Number, default: 0 },
    phone: { type: String, default: '' },
    dateOfBirth: { type: String, default: '' },
    profilePicPath: { type: String, default: '' },
    passwordResetToken: { type: String, default: '', index: true },
    passwordResetExpires: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    twoFactorEnabled: { type: Boolean, default: false },
    totpSecret: { type: String, default: '' },
    twoFactorConfirmedAt: { type: Date, default: null },
    /** Hashed one-time backup codes: [{ hash, usedAt }] */
    twoFactorBackupCodes: {
      type: [{
        hash: { type: String, required: true },
        usedAt: { type: Date, default: null },
      }],
      default: [],
    },
    twoFactorResetToken: { type: String, default: '', index: true },
    twoFactorResetExpires: { type: Date, default: null },
  },
  {
    timestamps: true,
  },
);

AgencyAccountSchema.methods.setPassword = function (password) {
  return new Promise((resolve, reject) => {
    if (!password) return reject(new Error('Missing Password'));
    bcrypt.hash(password, 10, (err, hash) => {
      if (err) return reject(err);
      this.password = hash;
      resolve(this);
    });
  });
};

AgencyAccountSchema.methods.authenticate = function (password) {
  return new Promise((resolve, reject) => {
    if (!password) return reject(new Error('MISSING_PASSWORD'));
    bcrypt.compare(password, this.password, (error, result) => {
      if (error) return reject(error);
      if (!result) return reject(new Error('Invalid Password'));
      resolve(this);
    });
  });
};

module.exports = mongoose.model('AgencyAccount', AgencyAccountSchema);
