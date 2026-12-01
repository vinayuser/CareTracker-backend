const Model = require('../../models/index');
const AgencyService = require('../admin/agency.service');
const SubscriptionPlanService = require('../admin/subscriptionPlan.service');
const RegistrationService = require('../registration/registration.service');
const {
  getStripe,
  isConfigured,
  dollarsToCents,
} = require('../common/stripe.service');

const getAgencyId = (req) => {
  const account = req.agency_owner;
  const agencyId = account?.agencyId?._id || account?.agencyId;
  if (!agencyId) throw new Error('Agency not found for this account');
  return agencyId;
};

const assertAgencyOwner = (req) => {
  if (!req.agency_owner) {
    throw new Error('Only agency owners can manage the subscription plan');
  }
};

const formatDateLabel = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    const raw = String(value);
    return raw.length >= 10 ? raw.slice(0, 10) : null;
  }
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
};

const getSubscription = async (req) => {
  assertAgencyOwner(req);
  const agencyId = getAgencyId(req);
  const agency = await Model.AgencyModel.findById(agencyId);
  if (!agency) throw new Error('Agency not found');

  const planDoc = agency.subscriptionPlanId
    ? await Model.SubscriptionPlanModel.findById(agency.subscriptionPlanId)
    : null;
  const plan = planDoc ? SubscriptionPlanService.formatPlan(planDoc) : null;
  const availablePlans = await SubscriptionPlanService.getActive();

  const nextDueDate = agency.nextPaymentDueAt
    || (plan
      ? AgencyService.getNextRenewalDate(
        agency.registeredAt || agency.createdAt,
        plan.billingCycle,
        agency.nextPaymentDueAt,
      )
      : null);

  const currentPrice = Number(plan?.price || 0);
  const plans = availablePlans.map((item) => {
    const price = Number(item.price || 0);
    const isCurrent = plan && String(item.id) === String(plan.id);
    return {
      ...item,
      isCurrent: Boolean(isCurrent),
      action: isCurrent
        ? 'current'
        : (!plan ? 'purchase' : (price >= currentPrice ? 'upgrade' : 'switch')),
    };
  });

  return {
    hasPlan: Boolean(plan),
    plan,
    agencyStatus: agency.status || 'Pending',
    subscription: {
      nextDueDate: nextDueDate ? new Date(nextDueDate).toISOString() : null,
      nextDueLabel: formatDateLabel(nextDueDate),
      daysLeft: AgencyService.daysUntilDate(nextDueDate),
      autoRenewal: agency.autoRenewal !== false && Boolean(plan),
    },
    availablePlans: plans,
  };
};

const createPaymentIntent = async (req, payload = {}) => {
  assertAgencyOwner(req);
  const agencyId = getAgencyId(req);
  const agency = await Model.AgencyModel.findById(agencyId);
  if (!agency) throw new Error('Agency not found');

  const plan = await Model.SubscriptionPlanModel.findById(payload.planId);
  if (!plan || plan.status !== 'Active' || plan.isActive === false) {
    throw new Error('Subscription Plan Not Found');
  }

  const currentId = agency.subscriptionPlanId ? String(agency.subscriptionPlanId) : '';
  if (currentId && currentId === String(plan._id)) {
    throw new Error('This plan is already active for your agency');
  }

  const amountDollars = Number(payload.amount != null ? payload.amount : plan.price);
  const amountCents = dollarsToCents(amountDollars);
  const billingCycle = plan.billingCycle || plan.billing_cycle || 'monthly';
  const email = String(payload.email || req.agency_owner.email || agency.email || '').trim().toLowerCase();
  const name = String(payload.name || req.agency_owner.fullName || agency.ownerName || '').trim();
  const mode = currentId ? 'upgrade' : 'purchase';

  if (amountCents === 0) {
    return {
      free: true,
      clientSecret: null,
      paymentIntentId: null,
      planId: String(plan._id),
      planName: plan.name,
      amount: amountDollars,
      currency: 'usd',
      billingCycle,
      mode,
    };
  }

  if (!isConfigured()) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY in the API environment.');
  }

  const stripe = getStripe();
  const intent = await stripe.paymentIntents.create({
    amount: amountCents,
    currency: 'usd',
    automatic_payment_methods: { enabled: true },
    receipt_email: email || undefined,
    description: `Caretraqer ${plan.name} (${billingCycle}) — agency ${mode}`,
    metadata: {
      planId: String(plan._id),
      planName: plan.name,
      billingCycle,
      source: `agency_${mode}`,
      agencyId: String(agency._id),
      customerEmail: email || '',
      customerName: name || '',
    },
  });

  return {
    free: false,
    clientSecret: intent.client_secret,
    paymentIntentId: intent.id,
    planId: String(plan._id),
    planName: plan.name,
    amount: amountDollars,
    currency: 'usd',
    billingCycle,
    mode,
  };
};

const confirmPaymentAndAssign = async (req, payload = {}) => {
  assertAgencyOwner(req);
  const agencyId = getAgencyId(req);
  const agency = await Model.AgencyModel.findById(agencyId);
  if (!agency) throw new Error('Agency not found');

  const planDoc = await Model.SubscriptionPlanModel.findById(payload.planId);
  if (!planDoc || planDoc.status !== 'Active' || planDoc.isActive === false) {
    throw new Error('Subscription Plan Not Found');
  }

  const currentId = agency.subscriptionPlanId ? String(agency.subscriptionPlanId) : '';
  if (currentId && currentId === String(planDoc._id)) {
    throw new Error('This plan is already active for your agency');
  }

  const payment = await RegistrationService.confirmStripePayment({
    planId: String(planDoc._id),
    amount: payload.amount != null ? payload.amount : planDoc.price,
    paymentIntentId: payload.paymentIntentId,
  });

  // Ensure Stripe metadata matches this agency when present
  if (payment.provider === 'stripe' && payment.transactionId && isConfigured()) {
    const stripe = getStripe();
    const intent = await stripe.paymentIntents.retrieve(payment.transactionId);
    const metaAgencyId = intent.metadata?.agencyId;
    if (metaAgencyId && metaAgencyId !== String(agency._id)) {
      throw new Error('Payment does not belong to this agency');
    }
  }

  const plan = SubscriptionPlanService.formatPlan(planDoc);
  const previousPlanId = currentId;
  agency.subscriptionPlanId = planDoc._id;
  if (agency.status === 'Pending') agency.status = 'Active';
  await agency.save();

  await AgencyService.recordSubscriptionPayment(agency._id, {
    plan,
    amount: payment.amount ?? plan.price,
    transactionId: payment.transactionId || `agency_${Date.now()}`,
    paymentMethod: payment.paymentMethod || null,
    status: 'Paid',
    paidAt: new Date(),
  });

  const refreshed = await getSubscription(req);
  return {
    ...refreshed,
    mode: previousPlanId ? 'upgrade' : 'purchase',
    payment,
  };
};

module.exports = {
  getSubscription,
  createPaymentIntent,
  confirmPaymentAndAssign,
  MESSAGE: {
    UPDATED: 'Subscription plan updated successfully',
  },
};
