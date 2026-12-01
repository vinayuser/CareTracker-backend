const Model = require('../../models/index');
const InvitationService = require('../admin/invitation.service');
const AgencyService = require('../admin/agency.service');
const {
  sendAgencyRegistrationWelcomeEmail,
  sendAdminAgencyOnboardedEmail,
  sendAgencyPaymentInvoiceEmail,
} = require('../common/mail.service');
const { getAdminEmails, agencyPortalUrl } = require('../common/notifyHelpers');
const NotificationService = require('../common/notification.service');
const {
  assertLoginIdentifiersAvailable,
} = require('../../common/emailAvailability');
const {
  getStripe,
  isConfigured,
  dollarsToCents,
  paymentMethodFromIntent,
} = require('../common/stripe.service');

const detectCardBrand = (digits) => {
  if (/^4/.test(digits)) return 'Visa';
  if (/^5[1-5]/.test(digits) || /^2[2-7]/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'American Express';
  if (/^6/.test(digits)) return 'Discover';
  return 'Card';
};

const sanitizePaymentMethod = (payload = {}) => {
  const digits = String(payload.cardNumber || payload.last4 || '').replace(/\D/g, '');
  const last4 = String(payload.last4 || digits.slice(-4) || '').slice(-4);
  if (!last4) return null;
  const [expMonth, expYear] = String(payload.expiry || '').split('/');
  return {
    brand: payload.brand || detectCardBrand(digits),
    last4,
    expMonth: String(payload.expMonth || expMonth || '').trim(),
    expYear: String(payload.expYear || expYear || '').trim(),
    nameOnCard: String(payload.nameOnCard || '').trim(),
    isDefault: true,
  };
};

const resolvePendingInvitationExclude = async (invitationToken) => {
  if (!invitationToken) return {};
  const invitation = await Model.InvitationModel.findOne({
    token: invitationToken,
    status: 'Pending',
  }).select('_id');
  return invitation ? { invitationId: invitation._id } : {};
};

const checkUserIdAvailability = async (userId, email, invitationToken) => {
  const normalizedUserId = String(userId || '').trim().toLowerCase();
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedUserId || normalizedUserId.length < 3) {
    throw new Error('Username must be at least 3 characters');
  }
  if (normalizedUserId.includes('@')) {
    throw new Error('Username cannot be an email address');
  }
  if (!normalizedEmail) {
    throw new Error('Email is required');
  }

  const exclude = await resolvePendingInvitationExclude(invitationToken);
  await assertLoginIdentifiersAvailable({
    userId: normalizedUserId,
    email: normalizedEmail,
    exclude,
  });
  return { available: true };
};

const createAccount = async (payload) => {
  const email = String(payload.email || '').trim().toLowerCase();
  const userId = String(payload.userId || '').trim().toLowerCase();
  if (!email) throw new Error('Email is required');
  if (!userId) throw new Error('Username is required');
  if (userId.includes('@')) throw new Error('Username cannot be an email address');

  const { assertStrongPassword } = require('../../validation/common/password');
  const password = assertStrongPassword(payload.password);

  const exclude = await resolvePendingInvitationExclude(payload.invitationToken);

  await assertLoginIdentifiersAvailable({
    email,
    userId,
    exclude,
  });

  const account = new Model.AgencyAccountModel({
    userId,
    email,
    fullName: payload.fullName,
    password: 'placeholder',
  });
  await account.setPassword(password);
  await account.save();

  if (exclude.invitationId) {
    account.invitationId = exclude.invitationId;
    await account.save();
  }

  return { userId: account.userId, email: account.email, fullName: account.fullName };
};

const notifyRegistrationComplete = async (req, {
  agency,
  plan,
  ownerEmail,
  ownerName,
  transactionId,
  amount,
}) => {
  const loginUrl = agencyPortalUrl(req, '/login');
  const invoiceAmount = amount ?? plan?.price;

  if (ownerEmail) {
    try {
      await sendAgencyRegistrationWelcomeEmail({
        to: ownerEmail,
        ownerName,
        agencyName: agency.name,
        planName: plan?.name,
        planPrice: plan?.price,
        loginUrl,
      });
    } catch (err) {
      console.error('[registration] welcome email failed', err.message);
    }

    try {
      await sendAgencyPaymentInvoiceEmail({
        to: ownerEmail,
        ownerName,
        agencyName: agency.name,
        planName: plan?.name,
        amount: invoiceAmount,
        billingCycle: plan?.billingCycle || plan?.billing_cycle || 'month',
        transactionId,
        paidAt: new Date(),
      });
    } catch (err) {
      console.error('[registration] invoice email failed', err.message);
    }
  }

  try {
    const adminEmails = await getAdminEmails();
    await Promise.all(adminEmails.map((to) => sendAdminAgencyOnboardedEmail({
      to,
      agencyName: agency.name,
      ownerName,
      ownerEmail,
      planName: plan?.name,
      planPrice: plan?.price,
      transactionId,
    })));
  } catch (err) {
    console.error('[registration] admin onboard email failed', err.message);
  }

  NotificationService.emit(async () => {
    await NotificationService.notifyPlatformAdmins({
      type: NotificationService.TYPES.AGENCY_ONBOARDED,
      category: 'system',
      title: `New agency onboarded: ${agency.name}`,
      body: `${ownerName || ownerEmail} registered on the ${plan?.name || 'subscription'} plan.`,
      tone: 'success',
      actionUrl: '/admin/agencies',
      entityType: 'Agency',
      entityId: agency._id,
      metadata: { ownerEmail, planName: plan?.name },
    });

    const owner = await Model.AgencyAccountModel.findOne({
      agencyId: agency._id,
      role: 'AGENCY_OWNER',
    }).select('_id');
    if (owner) {
      await NotificationService.notifyAccount(owner._id, {
        type: NotificationService.TYPES.REGISTRATION_COMPLETE,
        category: 'system',
        title: 'Welcome to Caretraqer',
        body: `${agency.name} is registered on the ${plan?.name || 'subscription'} plan. Check your email for login details.`,
        tone: 'success',
        actionUrl: '/agency/dashboard',
        entityType: 'Agency',
        entityId: agency._id,
        metadata: { planName: plan?.name },
      });
    }
  });
};

const submitRegistration = async (req, payload) => {
  let invitationDoc = null;
  if (payload.invitationToken) {
    const validated = await InvitationService.validateToken(payload.invitationToken);
    invitationDoc = validated.invitationDoc;
  }

  const plan = await Model.SubscriptionPlanModel.findById(payload.planId);
  if (!plan) throw new Error('Subscription Plan Not Found');

  const loginEmail = (payload.email || payload.userId || '').toLowerCase();
  const loginUserId = (payload.userId || payload.email || '').toLowerCase();
  let existingAccount = null;
  if (loginUserId || loginEmail) {
    existingAccount = await Model.AgencyAccountModel.findOne({
      $or: [
        ...(loginUserId ? [{ userId: loginUserId }] : []),
        ...(loginEmail ? [{ email: loginEmail }] : []),
      ],
    });
  }

  if (payload.userId && payload.password) {
    await assertLoginIdentifiersAvailable({
      email: loginEmail || loginUserId,
      userId: loginUserId,
      exclude: {
        invitationId: invitationDoc?._id,
        accountId: existingAccount?._id,
      },
    });
  }

  const agency = await Model.AgencyModel.create({
    name: payload.agencyName,
    legalName: payload.agencyName,
    email: payload.email,
    phone: payload.phone || '',
    address: payload.address || '',
    website: payload.website || '',
    agencyType: payload.agencyType || '',
    yearEstablished: payload.yearEstablished || '',
    serviceAreas: payload.serviceAreas || [],
    description: payload.description || '',
    ownerName: payload.fullName || '',
    status: 'Active',
    subscriptionPlanId: plan._id,
    usage: { clients: 0, caregivers: 0, users: 1, branches: 1 },
  });

  // One-time invite: invalidate immediately after agency is created and link agencyId for purge
  if (payload.invitationToken) {
    await InvitationService.markAccepted(payload.invitationToken, agency._id);
  }

  if (payload.userId && payload.password) {
    const { assertStrongPassword } = require('../../validation/common/password');
    const password = assertStrongPassword(payload.password);
    let account = existingAccount;
    if (!account) {
      account = new Model.AgencyAccountModel({
        userId: loginUserId,
        email: loginEmail || loginUserId,
        fullName: payload.fullName || '',
        role: 'AGENCY_OWNER',
        status: 'Active',
        password: 'placeholder',
      });
      await account.setPassword(password);
    }
    if (loginEmail) account.email = loginEmail;
    if (loginUserId) account.userId = loginUserId;
    account.agencyId = agency._id;
    account.role = account.role || 'AGENCY_OWNER';
    account.status = 'Active';
    if (payload.fullName) account.fullName = payload.fullName;
    if (invitationDoc) account.invitationId = invitationDoc._id;
    await account.save();
  }

  plan.assignedAgencies = plan.assignedAgencies || [];
  plan.assignedAgencies.push({ id: String(agency._id), name: agency.name });
  await plan.save();

  const ownerEmail = (payload.email || invitationDoc?.email || '').toLowerCase();
  const paymentMethod = payload.paymentMethod || sanitizePaymentMethod(payload);
  try {
    await AgencyService.recordSubscriptionPayment(agency._id, {
      plan,
      amount: payload.amount || plan.price,
      transactionId: payload.transactionId || `reg_${Date.now()}`,
      paymentMethod,
      status: 'Paid',
      paidAt: new Date(),
    });
  } catch (err) {
    console.error('[registration] billing record failed', err.message);
  }

  await notifyRegistrationComplete(req, {
    agency,
    plan,
    ownerEmail,
    ownerName: payload.fullName || agency.ownerName,
    transactionId: payload.transactionId || `reg_${Date.now()}`,
    amount: payload.amount || plan.price,
  });

  return AgencyService.formatAgency(agency);
};

const createStripePaymentIntent = async (payload = {}) => {
  const plan = await Model.SubscriptionPlanModel.findById(payload.planId);
  if (!plan) throw new Error('Subscription Plan Not Found');

  const amountDollars = Number(payload.amount != null ? payload.amount : plan.price);
  const amountCents = dollarsToCents(amountDollars);
  const billingCycle = plan.billingCycle || plan.billing_cycle || 'monthly';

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
    };
  }

  if (!isConfigured()) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY in the API environment.');
  }

  const stripe = getStripe();
  const email = String(payload.email || '').trim().toLowerCase();
  const name = String(payload.name || payload.fullName || '').trim();

  const intent = await stripe.paymentIntents.create({
    amount: amountCents,
    currency: 'usd',
    automatic_payment_methods: { enabled: true },
    receipt_email: email || undefined,
    description: `Caretraqer ${plan.name} (${billingCycle})`,
    metadata: {
      planId: String(plan._id),
      planName: plan.name,
      billingCycle,
      source: 'agency_registration',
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
  };
};

const confirmStripePayment = async (payload = {}) => {
  const plan = await Model.SubscriptionPlanModel.findById(payload.planId);
  if (!plan) throw new Error('Subscription Plan Not Found');

  const amountDollars = Number(payload.amount != null ? payload.amount : plan.price);
  const amountCents = dollarsToCents(amountDollars);
  const billingCycle = plan.billingCycle || plan.billing_cycle || 'monthly';

  if (amountCents === 0) {
    return {
      planId: String(plan._id),
      planName: plan.name,
      amount: amountDollars,
      status: 'paid',
      transactionId: `free_${Date.now()}`,
      billingCycle,
      paymentMethod: null,
      provider: 'free',
    };
  }

  const paymentIntentId = String(payload.paymentIntentId || '').trim();
  if (!paymentIntentId) throw new Error('paymentIntentId is required');
  if (!isConfigured()) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY in the API environment.');
  }

  const stripe = getStripe();
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ['payment_method'],
  });

  if (intent.status !== 'succeeded') {
    throw new Error(`Payment not completed (status: ${intent.status})`);
  }

  const metaPlanId = intent.metadata?.planId;
  if (metaPlanId && metaPlanId !== String(plan._id)) {
    throw new Error('Payment does not match the selected subscription plan');
  }

  if (Number(intent.amount) !== amountCents) {
    throw new Error('Paid amount does not match the subscription plan price');
  }

  let paymentMethod = paymentMethodFromIntent(intent);
  if (!paymentMethod && intent.payment_method) {
    const pmId = typeof intent.payment_method === 'string'
      ? intent.payment_method
      : intent.payment_method.id;
    if (pmId) {
      const pm = await stripe.paymentMethods.retrieve(pmId);
      paymentMethod = paymentMethodFromIntent({ payment_method: pm });
    }
  }
  if (!paymentMethod && intent.metadata?.customerName) {
    paymentMethod = {
      brand: 'Card',
      last4: '',
      expMonth: '',
      expYear: '',
      nameOnCard: intent.metadata.customerName,
      isDefault: true,
    };
  }

  return {
    planId: String(plan._id),
    planName: plan.name,
    amount: amountDollars,
    status: 'paid',
    transactionId: intent.id,
    billingCycle,
    paymentMethod,
    provider: 'stripe',
  };
};

/** @deprecated Prefer createStripePaymentIntent + confirmStripePayment */
const processPayment = async (payload) => {
  if (payload.paymentIntentId) {
    return confirmStripePayment(payload);
  }
  throw new Error('Card details must be entered through Stripe. Refresh and try again.');
};

const handleStripeWebhook = async (rawBody, signature) => {
  if (!isConfigured()) {
    throw new Error('Stripe is not configured');
  }
  const webhookSecret = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  const stripe = getStripe();

  let event;
  if (webhookSecret) {
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } else {
    event = typeof rawBody === 'string' || Buffer.isBuffer(rawBody)
      ? JSON.parse(rawBody.toString('utf8'))
      : rawBody;
  }

  if (event.type === 'payment_intent.succeeded') {
    const intent = event.data?.object;
    console.log('[stripe] payment_intent.succeeded', intent?.id, intent?.metadata?.planId);
  }

  return { received: true, type: event.type };
};

module.exports = {
  checkUserIdAvailability,
  createAccount,
  submitRegistration,
  processPayment,
  createStripePaymentIntent,
  confirmStripePayment,
  handleStripeWebhook,
};
