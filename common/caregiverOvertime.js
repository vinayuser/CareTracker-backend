/** Default regular weekly hours when a caregiver has no hire-time limit set. */
const DEFAULT_REGULAR_WEEKLY_HOURS = 40;

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function normalizeRegularWeeklyHours(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_REGULAR_WEEKLY_HOURS;
  return round2(n);
}

function normalizeMoneyRate(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return round2(n);
}

/** Extra OT dollars only: overtimeHours × overtimeExtraPerHour */
function overtimeExtraPay(overtimeHours, overtimeExtraPerHour) {
  return round2(Math.max(0, Number(overtimeHours) || 0) * normalizeMoneyRate(overtimeExtraPerHour));
}

/**
 * Full OT wage for OT hours: overtimeHours × (hourlyPayRate + overtimeExtraPerHour)
 * Falls back to extra-only when no base rate is set.
 */
function overtimeTotalPay(overtimeHours, hourlyPayRate, overtimeExtraPerHour) {
  const hours = Math.max(0, Number(overtimeHours) || 0);
  const base = normalizeMoneyRate(hourlyPayRate);
  const extra = normalizeMoneyRate(overtimeExtraPerHour);
  if (!hours) return 0;
  if (base > 0) return round2(hours * (base + extra));
  return round2(hours * extra);
}

/** Monday (YYYY-MM-DD) for the week containing `dateKey` (Mon–Sun weeks). */
function weekStartKey(dateKey) {
  const match = String(dateKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) return '';
  const day = date.getUTCDay(); // 0 Sun … 6 Sat
  const mondayOffset = day === 0 ? -6 : 1 - day;
  date.setUTCDate(date.getUTCDate() + mondayOffset);
  return date.toISOString().slice(0, 10);
}

function splitHours(workedHours, regularWeeklyHours) {
  const limit = normalizeRegularWeeklyHours(regularWeeklyHours);
  const worked = round2(Math.max(0, Number(workedHours) || 0));
  const regularHours = round2(Math.min(worked, limit));
  const overtimeHours = round2(Math.max(0, worked - limit));
  return { regularWeeklyHours: limit, regularHours, overtimeHours, totalHours: worked };
}

/**
 * Sum worked hours by Mon–Sun week, then apply each week's regular limit.
 * `visits` need `scheduledDate` (YYYY-MM-DD). `hoursForVisit(visit)` returns hours.
 */
function overtimeAcrossWeeks(visits, hoursForVisit, regularWeeklyHours) {
  const limit = normalizeRegularWeeklyHours(regularWeeklyHours);
  const byWeek = new Map();
  (visits || []).forEach((visit) => {
    const week = weekStartKey(visit.scheduledDate);
    if (!week) return;
    const hours = round2(hoursForVisit(visit));
    if (hours <= 0) return;
    byWeek.set(week, round2((byWeek.get(week) || 0) + hours));
  });

  let regularHours = 0;
  let overtimeHours = 0;
  let totalHours = 0;
  byWeek.forEach((hours) => {
    const split = splitHours(hours, limit);
    regularHours = round2(regularHours + split.regularHours);
    overtimeHours = round2(overtimeHours + split.overtimeHours);
    totalHours = round2(totalHours + split.totalHours);
  });

  return { regularWeeklyHours: limit, regularHours, overtimeHours, totalHours };
}

function withOvertimePay(hoursBreakdown, hourlyPayRate, overtimeExtraPerHour) {
  const base = normalizeMoneyRate(hourlyPayRate);
  const extra = normalizeMoneyRate(overtimeExtraPerHour);
  const overtimeHours = hoursBreakdown?.overtimeHours || 0;
  return {
    ...hoursBreakdown,
    hourlyPayRate: base,
    overtimeExtraPerHour: extra,
    overtimeExtraPay: overtimeExtraPay(overtimeHours, extra),
    overtimePay: overtimeTotalPay(overtimeHours, base, extra),
  };
}

module.exports = {
  DEFAULT_REGULAR_WEEKLY_HOURS,
  normalizeRegularWeeklyHours,
  normalizeMoneyRate,
  normalizeOvertimeExtraPerHour: normalizeMoneyRate,
  overtimeExtraPay,
  overtimeTotalPay,
  overtimePay: overtimeExtraPay,
  weekStartKey,
  splitHours,
  overtimeAcrossWeeks,
  withOvertimePay,
};
