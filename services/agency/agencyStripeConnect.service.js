const Model = require('../../models/index');
const { getStripe, isConfigured } = require('../common/stripe.service');

const getAgencyId = (req) => {
  const account = req.agency_owner;
  const agencyId = account?.agencyId?._id || account?.agencyId;
  if (!agencyId) {
    const err = new Error('Agency not found for this account');
    err.statusCode = 403;
    throw err;
  }
  return agencyId;
};

const assertAgencyOwner = (req) => {
  if (!req.agency_owner) {
    const err = new Error('Only the agency owner can manage Stripe Connect');
    err.statusCode = 403;
    throw err;
  }
};

const frontendBaseUrl = () => {
  const raw = String(process.env.FRONTEND_URL || 'http://localhost:5173').trim().replace(/\/$/, '');
  return raw || 'http://localhost:5173';
};

const formatConnectStatus = (agency, stripeAccount = null) => {
  const local = agency.stripeConnect || {};
  const accountId = String(stripeAccount?.id || local.accountId || '').trim();
  const detailsSubmitted = Boolean(
    stripeAccount ? stripeAccount.details_submitted : local.detailsSubmitted,
  );
  const chargesEnabled = Boolean(
    stripeAccount ? stripeAccount.charges_enabled : local.chargesEnabled,
  );
  const payoutsEnabled = Boolean(
    stripeAccount ? stripeAccount.payouts_enabled : local.payoutsEnabled,
  );
  return {
    configured: isConfigured(),
    connected: Boolean(accountId),
    accountId,
    detailsSubmitted,
    chargesEnabled,
    payoutsEnabled,
    readyForLmsPayments: Boolean(accountId && chargesEnabled),
    connectedAt: local.connectedAt || null,
  };
};

const syncAgencyFromStripeAccount = async (agency, stripeAccount) => {
  if (!agency.stripeConnect) agency.stripeConnect = {};
  agency.stripeConnect.accountId = stripeAccount.id;
  agency.stripeConnect.detailsSubmitted = Boolean(stripeAccount.details_submitted);
  agency.stripeConnect.chargesEnabled = Boolean(stripeAccount.charges_enabled);
  agency.stripeConnect.payoutsEnabled = Boolean(stripeAccount.payouts_enabled);
  if (!agency.stripeConnect.connectedAt) {
    agency.stripeConnect.connectedAt = new Date();
  }
  agency.stripeConnect.disconnectedAt = null;
  agency.markModified('stripeConnect');
  await agency.save();
  return agency;
};

const requireStripe = () => {
  if (!isConfigured()) {
    const err = new Error('Stripe is not configured. Set STRIPE_SECRET_KEY in the API environment.');
    err.statusCode = 503;
    throw err;
  }
  return getStripe();
};

const getStatus = async (req) => {
  assertAgencyOwner(req);
  const agencyId = getAgencyId(req);
  const agency = await Model.AgencyModel.findById(agencyId);
  if (!agency) {
    const err = new Error('Agency not found');
    err.statusCode = 404;
    throw err;
  }

  const accountId = String(agency.stripeConnect?.accountId || '').trim();
  if (!accountId || !isConfigured()) {
    return formatConnectStatus(agency);
  }

  try {
    const stripe = getStripe();
    const stripeAccount = await stripe.accounts.retrieve(accountId);
    await syncAgencyFromStripeAccount(agency, stripeAccount);
    return formatConnectStatus(agency, stripeAccount);
  } catch (error) {
    console.error('[stripe-connect] status sync failed', error.message);
    return formatConnectStatus(agency);
  }
};

const createOnboardingLink = async (req) => {
  assertAgencyOwner(req);
  const agencyId = getAgencyId(req);
  const agency = await Model.AgencyModel.findById(agencyId);
  if (!agency) {
    const err = new Error('Agency not found');
    err.statusCode = 404;
    throw err;
  }

  const stripe = requireStripe();
  let accountId = String(agency.stripeConnect?.accountId || '').trim();

  if (!accountId) {
    const account = await stripe.accounts.create({
      type: 'express',
      email: agency.email || undefined,
      business_profile: {
        name: agency.name || undefined,
        url: agency.website || undefined,
        product_description: 'Home care agency training (LMS) course fees',
      },
      capabilities: {
        card_payments: { requested: true },
        transfers: { requested: true },
      },
      metadata: {
        agencyId: String(agency._id),
        platform: 'caretraqer',
      },
    });
    accountId = account.id;
    await syncAgencyFromStripeAccount(agency, account);
  }

  const base = frontendBaseUrl();
  const link = await stripe.accountLinks.create({
    account: accountId,
    refresh_url: `${base}/agency/settings?stripe=refresh`,
    return_url: `${base}/agency/settings?stripe=return`,
    type: 'account_onboarding',
  });

  return {
    url: link.url,
    accountId,
    expiresAt: link.expires_at ? new Date(link.expires_at * 1000).toISOString() : null,
  };
};

const disconnect = async (req) => {
  assertAgencyOwner(req);
  const agencyId = getAgencyId(req);
  const agency = await Model.AgencyModel.findById(agencyId);
  if (!agency) {
    const err = new Error('Agency not found');
    err.statusCode = 404;
    throw err;
  }

  const accountId = String(agency.stripeConnect?.accountId || '').trim();
  if (accountId && isConfigured()) {
    try {
      const stripe = getStripe();
      await stripe.accounts.del(accountId);
    } catch (error) {
      // Account may already be deleted in Stripe — still clear local linkage.
      console.error('[stripe-connect] disconnect delete failed', error.message);
    }
  }

  agency.stripeConnect = {
    accountId: '',
    detailsSubmitted: false,
    chargesEnabled: false,
    payoutsEnabled: false,
    connectedAt: null,
    disconnectedAt: new Date(),
  };
  agency.markModified('stripeConnect');
  await agency.save();
  return formatConnectStatus(agency);
};

/** Used by LMS payment flow — returns ready Connect account or throws. */
const requireLmsPayoutAccount = async (agencyId) => {
  const agency = await Model.AgencyModel.findById(agencyId).select('name stripeConnect lmsEnabled');
  if (!agency) {
    const err = new Error('Agency not found');
    err.statusCode = 404;
    throw err;
  }
  let accountId = String(agency.stripeConnect?.accountId || '').trim();
  let chargesEnabled = Boolean(agency.stripeConnect?.chargesEnabled);

  if (accountId && isConfigured()) {
    try {
      const stripe = getStripe();
      const stripeAccount = await stripe.accounts.retrieve(accountId);
      await syncAgencyFromStripeAccount(agency, stripeAccount);
      accountId = stripeAccount.id;
      chargesEnabled = Boolean(stripeAccount.charges_enabled);
    } catch (error) {
      console.error('[stripe-connect] LMS payout account sync failed', error.message);
    }
  }

  if (!accountId || !chargesEnabled) {
    const err = new Error(
      'This agency has not finished connecting Stripe. Paid LMS checkout is unavailable until the agency owner connects payouts in Agency Settings.',
    );
    err.statusCode = 400;
    throw err;
  }

  return {
    accountId,
    agencyName: agency.name || '',
  };
};

module.exports = {
  getStatus,
  createOnboardingLink,
  disconnect,
  requireLmsPayoutAccount,
  formatConnectStatus,
};
