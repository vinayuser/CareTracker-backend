const BUILTIN_ASSESSMENT_FORMS = [
  { code: '110', title: 'Physical Assessment & Information', short: 'Physical Assessment', description: 'Clinical assessment, ADLs, vitals, history', locked: true, sortOrder: 1 },
  { code: '324', title: 'What Personal Assistants May NOT Do', short: 'PA May Not Do', description: 'Scope of practice acknowledgement', locked: false, sortOrder: 2 },
  { code: '325', title: 'Participant Agreement Release', short: 'Participant Release', description: 'Property & household use release', locked: false, sortOrder: 3 },
  { code: '350', title: 'Client Handbook Acknowledgement', short: 'Handbook', description: 'Receipt of client handbook', locked: false, sortOrder: 4 },
  { code: '400', title: 'Care Instructions', short: 'Care Instructions', description: 'Task checklist & frequency', locked: false, sortOrder: 5 },
  { code: '410', title: 'Care Plan Acknowledgement', short: 'Care Plan Ack', description: 'Service plan acknowledgement', locked: false, sortOrder: 6 },
  { code: '610', title: 'Client Concerns & Grievance', short: 'Grievance', description: 'Grievance process acknowledgement', locked: false, sortOrder: 7 },
  { code: '790', title: 'Case Notes', short: 'Case Notes', description: 'Visit / case notes log', locked: false, sortOrder: 8 },
  { code: '800', title: 'Discrimination Notice', short: 'Nondiscrimination', description: 'Nondiscrimination notice acknowledgement', locked: false, sortOrder: 9 },
  { code: '1009', title: 'Consent for Homecare Services', short: 'Consent for Services', description: 'Services agreement & consents', locked: false, sortOrder: 10 },
  { code: '1081', title: 'Consent to Release / Obtain Information', short: 'Release of Info', description: 'HIPAA authorization to release/obtain', locked: false, sortOrder: 11 },
  { code: '1082', title: 'HIPAA Notice of Privacy', short: 'HIPAA Notice', description: 'Privacy practices acknowledgement', locked: false, sortOrder: 12 },
  { code: '1083', title: 'Assignment of Benefits', short: 'Assignment of Benefits', description: 'Insurance assignment & financial responsibility', locked: false, sortOrder: 13 },
  { code: '7000', title: 'Emergency Plan', short: 'Emergency Plan', description: 'Emergency contacts & priority level', locked: false, sortOrder: 14 },
  { code: '7050', title: 'Home Environment Safety Checklist', short: 'Home Safety', description: 'Y / N / R safety checklist', locked: false, sortOrder: 15 },
];

const BUILTIN_FORM_CODES = BUILTIN_ASSESSMENT_FORMS.map((f) => f.code);
const LOCKED_FORM_CODE = '110';

module.exports = {
  BUILTIN_ASSESSMENT_FORMS,
  BUILTIN_FORM_CODES,
  LOCKED_FORM_CODE,
};
