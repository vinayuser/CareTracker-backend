/** Keep in sync with admin/src/constants/agencyModules.js */
const OWNER_ONLY_MODULES = [
  'AGENCY_HR_STAFF',
  'AGENCY_SETTINGS',
  'AGENCY_LMS_PAYMENTS',
];

const MODULE_GROUPS = [
  { title: 'Overview', keys: ['AGENCY_DASHBOARD'] },
  {
    title: 'Client Management',
    keys: [
      'AGENCY_LEADS',
      'AGENCY_ASSESSMENTS',
      'AGENCY_CLIENTS',
      'AGENCY_CARE_PLANS',
      'AGENCY_SCHEDULE',
      'AGENCY_INSURANCE_INTAKE',
    ],
  },
  {
    title: 'EVV',
    keys: [
      'AGENCY_EVV_DASHBOARD',
      'AGENCY_EVV_LOGS',
      'AGENCY_EVV_EXCEPTIONS',
      'AGENCY_EVV_UNVERIFIED',
      'AGENCY_EVV_ENROLLMENTS',
      'AGENCY_EVV_SETTINGS',
    ],
  },
  {
    title: 'Billing',
    keys: ['AGENCY_BILLING'],
  },
  {
    title: 'Reports',
    keys: ['AGENCY_REPORTS', 'AGENCY_TIME_CARD'],
  },
  {
    title: 'Caregivers',
    keys: ['AGENCY_CAREGIVERS', 'AGENCY_HOLIDAYS', 'AGENCY_LEAVE_POLICY', 'AGENCY_LEAVE_REQUESTS'],
  },
  {
    title: 'Human Resources',
    keys: ['AGENCY_HIRING_PIPELINE', 'AGENCY_JOBS', 'AGENCY_CANDIDATES'],
  },
  {
    title: 'Marketing',
    keys: [
      'AGENCY_EMAIL_CAMPAIGNS',
      'AGENCY_EMAIL_TEMPLATES',
      'AGENCY_EMAIL_LISTS',
      'AGENCY_EMAIL_IMPORT',
      'AGENCY_EMAIL_SETTINGS',
    ],
  },
  {
    title: 'Learning',
    keys: ['AGENCY_LMS_COURSES', 'AGENCY_LMS_BUILDER', 'AGENCY_LMS_BRANDING'],
  },
];

const MODULE_LABELS = {
  AGENCY_DASHBOARD: 'Dashboard',
  AGENCY_LEADS: 'Leads',
  AGENCY_CLIENTS: 'Clients',
  AGENCY_INSURANCE_INTAKE: 'Insurance Intake',
  AGENCY_ASSESSMENTS: 'Assessments',
  AGENCY_CARE_PLANS: 'Care Plans',
  AGENCY_SCHEDULE: 'Schedules',
  AGENCY_EVV_DASHBOARD: 'EVV Dashboard',
  AGENCY_EVV_LOGS: 'EVV Logs',
  AGENCY_EVV_EXCEPTIONS: 'Exceptions',
  AGENCY_EVV_UNVERIFIED: 'Unverified Visits',
  AGENCY_EVV_ENROLLMENTS: 'Enrollments',
  AGENCY_EVV_SETTINGS: 'EVV Settings',
  AGENCY_BILLING: 'Invoices',
  AGENCY_REPORTS: 'EVV Summary Report',
  AGENCY_TIME_CARD: 'Time Card',
  AGENCY_CAREGIVERS: 'Caregivers',
  AGENCY_HOLIDAYS: 'Holiday Master',
  AGENCY_LEAVE_POLICY: 'Leave Policy',
  AGENCY_LEAVE_REQUESTS: 'Leave Requests',
  AGENCY_HIRING_PIPELINE: 'Hiring Pipeline',
  AGENCY_JOBS: 'Jobs',
  AGENCY_CANDIDATES: 'Candidates',
  AGENCY_EMAIL_CAMPAIGNS: 'Email Campaigns',
  AGENCY_EMAIL_TEMPLATES: 'Email Templates',
  AGENCY_EMAIL_LISTS: 'Lists & Segments',
  AGENCY_EMAIL_IMPORT: 'Import Contacts',
  AGENCY_EMAIL_SETTINGS: 'Marketing Settings',
  AGENCY_LMS_COURSES: 'LMS Courses',
  AGENCY_LMS_BUILDER: 'AI Course Builder',
  AGENCY_LMS_BRANDING: 'Certificate branding',
  AGENCY_LMS_PAYMENTS: 'LMS Payments',
};

const HR_ASSIGNABLE_MODULES = [...new Set(MODULE_GROUPS.flatMap((group) => group.keys))];

const DEFAULT_HR_MODULES = [
  'AGENCY_DASHBOARD',
  'AGENCY_BILLING',
  'AGENCY_REPORTS',
  'AGENCY_TIME_CARD',
  'AGENCY_CAREGIVERS',
  'AGENCY_HOLIDAYS',
  'AGENCY_LEAVE_POLICY',
  'AGENCY_LEAVE_REQUESTS',
  'AGENCY_HIRING_PIPELINE',
  'AGENCY_JOBS',
  'AGENCY_CANDIDATES',
  'AGENCY_EMAIL_CAMPAIGNS',
  'AGENCY_EMAIL_TEMPLATES',
  'AGENCY_EMAIL_LISTS',
  'AGENCY_EMAIL_IMPORT',
  'AGENCY_EMAIL_SETTINGS',
];

const sanitizeModuleAccess = (modules) => {
  if (!Array.isArray(modules)) return [...DEFAULT_HR_MODULES];
  const allowed = new Set(HR_ASSIGNABLE_MODULES);
  const unique = [...new Set(modules.filter((key) => allowed.has(key)))];
  return unique.length > 0 ? unique : [...DEFAULT_HR_MODULES];
};

module.exports = {
  OWNER_ONLY_MODULES,
  MODULE_GROUPS,
  MODULE_LABELS,
  HR_ASSIGNABLE_MODULES,
  DEFAULT_HR_MODULES,
  sanitizeModuleAccess,
};
