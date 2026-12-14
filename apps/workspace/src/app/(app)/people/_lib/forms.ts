import {
  CreateEmployeeBodySchema,
  CreateEmployeeBankAccountBodySchema,
  CreateManagerAssignmentBodySchema,
  CreatePositionAssignmentBodySchema,
  RecordEmployeeExitBodySchema,
  RehireEmployeeBodySchema,
  UpdateEmployeeBodySchema,
  UpdateEmployeePersonalBodySchema,
  type CreateEmployeeBody,
  type CreateEmployeeBankAccountBody,
  type CreateManagerAssignmentBody,
  type CreatePositionAssignmentBody,
  type RecordEmployeeExitBody,
  type RehireEmployeeBody,
  type UpdateEmployeeBody,
  type UpdateEmployeePersonalBody,
} from '@bos/contracts';

export type FormResult<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> };

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};
const nullable = (form: FormData, name: string): string | null => {
  const value = text(form, name).trim();
  return value === '' ? null : value;
};
const version = (form: FormData): number => Number(text(form, 'expectedVersion'));
const checked = (form: FormData, name: string): boolean => form.get(name) === 'on';

const WORDS: Record<string, string> = {
  employeeNo: 'Enter the employee number.',
  legalName: 'Enter the legal name.',
  workEmail: 'Enter a valid email address.',
  personalEmail: 'Enter a valid email address.',
  employmentType: 'Choose the employment type.',
  exitDate: 'Choose the exit date.',
  exitReason: 'Enter the reason.',
  managerEmployeeId: 'Choose the manager.',
  positionId: 'Choose the position.',
  effectiveFrom: 'Choose the start date.',
  accountNumber: 'Enter the account number.',
  bankName: 'Enter the bank.',
  accountName: 'Enter the account name.',
};

function result<T>(
  schema: {
    safeParse(
      value: unknown,
    ):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  candidate: unknown,
): FormResult<T> {
  const parsed = schema.safeParse(candidate);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path.map(String).join('.');
    errors[field] ??= WORDS[field] ?? WORDS[issue.path.at(-1)?.toString() ?? ''] ?? issue.message;
  }
  return { ok: false, errors };
}

function address(form: FormData, prefix: string) {
  const line1 = text(form, `${prefix}.line1`).trim();
  const line2 = nullable(form, `${prefix}.line2`);
  const municipality = nullable(form, `${prefix}.municipality`);
  const district = nullable(form, `${prefix}.district`);
  const province = nullable(form, `${prefix}.province`);
  const country = text(form, `${prefix}.country`).trim() || 'NP';
  if (!line1 && !line2 && !municipality && !district && !province) return null;
  return { line1, line2, municipality, district, province, country };
}

export function parseEmployeeForm(form: FormData): FormResult<CreateEmployeeBody> {
  return result(CreateEmployeeBodySchema, {
    employeeNo: text(form, 'employeeNo'),
    legalName: text(form, 'legalName'),
    preferredName: nullable(form, 'preferredName'),
    workEmail: nullable(form, 'workEmail'),
    workPhone: nullable(form, 'workPhone'),
    employmentType: text(form, 'employmentType'),
    joinDate: nullable(form, 'joinDate'),
    probationEndDate: nullable(form, 'probationEndDate'),
    userId: nullable(form, 'userId'),
  });
}

export function parseEmployeeUpdateForm(form: FormData): FormResult<UpdateEmployeeBody> {
  const employee: Record<string, unknown> = {};
  for (const key of ['employeeNo', 'legalName', 'employmentType'])
    if (form.has(key)) employee[key] = text(form, key);
  for (const key of [
    'preferredName',
    'workEmail',
    'workPhone',
    'joinDate',
    'probationEndDate',
    'confirmedOn',
  ])
    if (form.has(key)) employee[key] = nullable(form, key);
  return result(UpdateEmployeeBodySchema, { expectedVersion: version(form), employee });
}

export function parsePersonalForm(form: FormData): FormResult<UpdateEmployeePersonalBody> {
  const emergencyName = text(form, 'emergencyContact.name').trim();
  const emergencyRelationship = text(form, 'emergencyContact.relationship').trim();
  const emergencyPhone = text(form, 'emergencyContact.phone').trim();
  const emergencyContact =
    emergencyName || emergencyRelationship || emergencyPhone
      ? { name: emergencyName, relationship: emergencyRelationship, phone: emergencyPhone }
      : null;
  return result(UpdateEmployeePersonalBodySchema, {
    expectedVersion: version(form),
    personal: {
      gender: nullable(form, 'gender'),
      dateOfBirth: nullable(form, 'dateOfBirth'),
      personalEmail: nullable(form, 'personalEmail'),
      personalPhone: nullable(form, 'personalPhone'),
      currentAddress: address(form, 'currentAddress'),
      permanentAddress: address(form, 'permanentAddress'),
      emergencyContact,
    },
  });
}

export function parseExitForm(form: FormData): FormResult<RecordEmployeeExitBody> {
  return result(RecordEmployeeExitBodySchema, {
    expectedVersion: version(form),
    exitDate: text(form, 'exitDate'),
    exitReason: text(form, 'exitReason'),
  });
}

export function parseRehireForm(form: FormData): FormResult<RehireEmployeeBody> {
  return result(RehireEmployeeBodySchema, {
    employeeNo: text(form, 'employeeNo'),
    joinDate: text(form, 'joinDate'),
    employmentType: text(form, 'employmentType'),
    linkUser: checked(form, 'linkUser'),
  });
}

export function parseManagerForm(form: FormData): FormResult<CreateManagerAssignmentBody> {
  return result(CreateManagerAssignmentBodySchema, {
    managerEmployeeId: text(form, 'managerEmployeeId'),
    kind: 'functional',
    effectiveFrom: text(form, 'effectiveFrom'),
  });
}

export function parsePositionForm(form: FormData): FormResult<CreatePositionAssignmentBody> {
  return result(CreatePositionAssignmentBodySchema, {
    positionId: text(form, 'positionId'),
    effectiveFrom: text(form, 'effectiveFrom'),
    isPrimary: checked(form, 'isPrimary'),
  });
}

export function parseBankAccountForm(form: FormData): FormResult<CreateEmployeeBankAccountBody> {
  return result(CreateEmployeeBankAccountBodySchema, {
    bankName: text(form, 'bankName'),
    branch: nullable(form, 'branch'),
    accountName: text(form, 'accountName'),
    accountNumber: text(form, 'accountNumber'),
    isPrimary: checked(form, 'isPrimary'),
  });
}
