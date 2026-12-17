const PERIODS = {
  week: { label: '1 week', days: 7 },
  '2weeks': { label: '2 weeks', days: 14 },
  '4weeks': { label: '4 weeks', days: 28 },
  month: { label: 'Calendar month' },
  custom: { label: 'Custom range' },
};

const parseIsoDate = (value) => {
  const match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
};

const toIsoDate = (date) => [
  date.getFullYear(),
  String(date.getMonth() + 1).padStart(2, '0'),
  String(date.getDate()).padStart(2, '0'),
].join('-');

const todayIsoDate = () => toIsoDate(new Date());

const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

const daysInclusive = (start, end) => Math.round((end.getTime() - start.getTime()) / 86400000) + 1;

const lastDayOfMonth = (year, monthIndex) => new Date(year, monthIndex + 1, 0);

const round2 = (value) => Math.round(Number(value || 0) * 100) / 100;

const monthValueFromDate = (value) => {
  const date = parseIsoDate(value) || new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};

const resolveQuotePeriod = ({ periodType, startDate, endDate, month } = {}) => {
  const type = PERIODS[periodType] ? periodType : 'month';
  let start = parseIsoDate(startDate) || parseIsoDate(todayIsoDate());

  let end;
  if (type === 'month') {
    const match = String(month || monthValueFromDate(startDate)).match(/^(\d{4})-(\d{2})$/);
    const year = match ? Number(match[1]) : start.getFullYear();
    const monthIndex = match ? Number(match[2]) - 1 : start.getMonth();
    const monthStart = new Date(year, monthIndex, 1);
    const monthEnd = lastDayOfMonth(year, monthIndex);
    start = start >= monthStart && start <= monthEnd ? start : monthStart;
    end = monthEnd;
  } else if (type === 'custom') {
    end = parseIsoDate(endDate) || start;
    if (end < start) end = start;
  } else {
    end = addDays(start, PERIODS[type].days - 1);
  }

  const days = Math.max(1, daysInclusive(start, end));
  const weeks = type === 'week' ? 1
    : type === '2weeks' ? 2
      : type === '4weeks' || type === 'month' ? 4
        : Math.max(1, Math.round(days / 7));
  return {
    periodType: type,
    periodLabel: PERIODS[type].label,
    startDate: toIsoDate(start),
    endDate: toIsoDate(end),
    days,
    weeks,
  };
};

const buildQuoteEstimate = ({
  hourlyRate,
  weeklyHours,
  periodType,
  startDate,
  endDate,
  month,
} = {}) => {
  const rate = Math.max(0, Number(hourlyRate) || 0);
  const hours = Math.max(0, Number(weeklyHours) || 0);
  const period = resolveQuotePeriod({ periodType, startDate, endDate, month });
  const weeklyPrice = round2(rate * hours);
  const estimatedHours = round2(hours * period.weeks);
  const estimatedTotal = round2(weeklyPrice * period.weeks);
  return {
    ...period,
    hourlyRate: rate,
    weeklyHours: hours,
    weeklyPrice,
    estimatedHours,
    estimatedTotal,
  };
};

module.exports = {
  PERIODS,
  buildQuoteEstimate,
  resolveQuotePeriod,
};
