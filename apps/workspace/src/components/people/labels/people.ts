import type {
  EmployeeBankAccountStatus,
  EmployeeGender,
  EmployeeIdentifierKind,
  EmployeeStatus,
  EmploymentType,
} from '@bos/contracts';

export const EMPLOYEE_STATUS_LABELS: Readonly<Record<EmployeeStatus, string>> = {
  onboarding: 'Onboarding',
  active: 'Active',
  suspended: 'Suspended',
  exited: 'Exited',
};
export const EMPLOYMENT_TYPE_LABELS: Readonly<Record<EmploymentType, string>> = {
  permanent: 'Permanent',
  probation: 'Probation',
  contract: 'Contract',
  part_time: 'Part time',
  intern: 'Intern',
  consultant: 'Consultant',
};
export const EMPLOYEE_GENDER_LABELS: Readonly<Record<EmployeeGender, string>> = {
  female: 'Female',
  male: 'Male',
  other: 'Other',
  undisclosed: 'Undisclosed',
};
export const EMPLOYEE_IDENTIFIER_KIND_LABELS: Readonly<Record<EmployeeIdentifierKind, string>> = {
  pan: 'PAN',
  citizenship: 'Citizenship',
  ssf: 'SSF',
  passport: 'Passport',
  other: 'Other',
};
export const EMPLOYEE_BANK_ACCOUNT_STATUS_LABELS: Readonly<
  Record<EmployeeBankAccountStatus, string>
> = {
  active: 'Active',
  retired: 'Retired',
};
