const Stripe = require('stripe');

let stripeClient = null;

const getSecretKey = () => String(process.env.STRIPE_SECRET_KEY || '').trim();

const isConfigured = () => Boolean(getSecretKey());

const getStripe = () => {
  const key = getSecretKey();
  if (!key) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY in backend/config/.env');
  }
  if (!stripeClient) {
    stripeClient = new Stripe(key);
  }
  return stripeClient;
};

const dollarsToCents = (amount) => {
  const dollars = Number(amount);
  if (!Number.isFinite(dollars) || dollars < 0) {
    throw new Error('Invalid payment amount');
  }
  return Math.round(dollars * 100);
};

const paymentMethodFromIntent = (paymentIntent) => {
  const pm = paymentIntent?.payment_method;
  if (!pm || typeof pm === 'string') return null;
  const card = pm.card || {};
  const last4 = String(card.last4 || '').slice(-4);
  if (!last4) return null;
  return {
    brand: card.brand ? String(card.brand).replace(/^\w/, (c) => c.toUpperCase()) : 'Card',
    last4,
    expMonth: card.exp_month != null ? String(card.exp_month).padStart(2, '0') : '',
    expYear: card.exp_year != null ? String(card.exp_year).slice(-2) : '',
    nameOnCard: String(pm.billing_details?.name || '').trim(),
    isDefault: true,
  };
};

module.exports = {
  getStripe,
  isConfigured,
  dollarsToCents,
  paymentMethodFromIntent,
};
