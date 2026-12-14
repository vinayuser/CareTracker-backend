const mongoose = require('mongoose');

const UsageSchema = new mongoose.Schema(
  {
    clients: { type: Number, default: 0 },
    caregivers: { type: Number, default: 0 },
    users: { type: Number, default: 0 },
    branches: { type: Number, default: 0 },
  },
  { _id: false },
);

const PaymentMethodSchema = new mongoose.Schema(
  {
    brand: { type: String, default: '' },
    last4: { type: String, default: '' },
    expMonth: { type: String, default: '' },
    expYear: { type: String, default: '' },
    nameOnCard: { type: String, default: '' },
    isDefault: { type: Boolean, default: false },
  },
  { _id: true },
);

const AgencySchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    legalName: { type: String, default: '' },
    email: { type: String, required: true },
    phone: { type: String, default: '' },
    city: { type: String, default: '' },
    state: { type: String, default: '' },
    ein: { type: String, default: '' },
    timezone: { type: String, default: '' },
    ownerName: { type: String, default: '' },
    agencyType: { type: String, default: '' },
    yearEstablished: { type: String, default: '' },
    website: { type: String, default: '' },
    address: { type: String, default: '' },
    fax: { type: String, default: '' },
    serviceAreas: [{ type: String }],
    description: { type: String, default: '' },
    status: {
      type: String,
      enum: ['Active', 'Pending', 'Inactive', 'Suspended', 'Archived'],
      default: 'Pending',
    },
    /** Previous status before archive — used when restoring. */
    statusBeforeArchive: { type: String, default: '' },
    archivedAt: { type: Date, default: null },
    subscriptionPlanId: { type: mongoose.Schema.Types.ObjectId, ref: 'SubscriptionPlan' },
    usage: { type: UsageSchema, default: () => ({}) },
    autoRenewal: { type: Boolean, default: true },
    taxRate: { type: Number, default: 0 },
    addOnAmount: { type: Number, default: 0 },
    paymentMethods: { type: [PaymentMethodSchema], default: [] },
    /** Next subscription charge / renewal date */
    nextPaymentDueAt: { type: Date, default: null, index: true },
    /** Tracks which day-offset reminders were already sent for the current due date */
    paymentReminder: {
      dueAt: { type: Date, default: null },
      sentOffsets: { type: [Number], default: [] },
    },
    registeredAt: { type: String, default: () => new Date().toISOString().split('T')[0] },
    iconColor: { type: String, default: 'bg-blue-100 text-blue-600' },
    logoPath: { type: String, default: '' },
    /** Platform admin entitlement — when true, agency can use Caretraqer LMS. */
    lmsEnabled: { type: Boolean, default: false },
    /**
     * Stripe Connect (Express) — LMS course payments go directly to this account.
     * Caretraqer does not take an application fee on LMS charges.
     */
    stripeConnect: {
      accountId: { type: String, default: '' },
      detailsSubmitted: { type: Boolean, default: false },
      chargesEnabled: { type: Boolean, default: false },
      payoutsEnabled: { type: Boolean, default: false },
      connectedAt: { type: Date, default: null },
      disconnectedAt: { type: Date, default: null },
    },
    /** Shared LMS certificate branding (logo + watermark) reused across all courses. */
    lmsBranding: {
      logoPath: { type: String, default: '' },
      logoName: { type: String, default: '' },
      /** Percent of default logo size on certificates (50–200). */
      logoSize: { type: Number, default: 100, min: 50, max: 200 },
      watermarkPath: { type: String, default: '' },
      watermarkName: { type: String, default: '' },
      watermarkOpacity: { type: Number, default: 0.12, min: 0, max: 1 },
      /** Percent of default watermark size on certificates (50–200). */
      watermarkSize: { type: Number, default: 100, min: 50, max: 200 },
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model('Agency', AgencySchema);
