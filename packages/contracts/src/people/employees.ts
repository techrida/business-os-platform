// Employee record (P7 unit H02; US-501, US-106): the record kept apart from the login user, its identity numbers
// and bank accounts. Keys outside the directory group of a DTO are present only when the caller may read them.
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import {
  EmployeeRefDtoSchema,
  PeopleExpectedVersionSchema,
  PeopleReasonSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';

export const EMPLOYMENT_TYPES = [
  'permanent',
  'probation',
  'contract',
  'part_time',
  'intern',
  'consultant',
] as const;
export const EmploymentTypeSchema = z.enum(EMPLOYMENT_TYPES);
export type EmploymentType = z.infer<typeof EmploymentTypeSchema>;

export const EMPLOYEE_STATUSES = ['onboarding', 'active', 'suspended', 'exited'] as const;
export const EmployeeStatusSchema = z.enum(EMPLOYEE_STATUSES);
export type EmployeeStatus = z.infer<typeof EmployeeStatusSchema>;

export const EMPLOYEE_GENDERS = ['female', 'male', 'other', 'undisclosed'] as const;
export const EmployeeGenderSchema = z.enum(EMPLOYEE_GENDERS);
export type EmployeeGender = z.infer<typeof EmployeeGenderSchema>;

export const EMPLOYEE_IDENTIFIER_KINDS = [
  'pan',
  'citizenship',
  'ssf',
  'passport',
  'other',
] as const;
export const EmployeeIdentifierKindSchema = z.enum(EMPLOYEE_IDENTIFIER_KINDS);
export type EmployeeIdentifierKind = z.infer<typeof EmployeeIdentifierKindSchema>;

export const EMPLOYEE_BANK_ACCOUNT_STATUSES = ['active', 'retired'] as const;
export const EmployeeBankAccountStatusSchema = z.enum(EMPLOYEE_BANK_ACCOUNT_STATUSES);
export type EmployeeBankAccountStatus = z.infer<typeof EmployeeBankAccountStatusSchema>;

const EmployeeNoSchema = z.string().trim().min(1).max(40);
/** Omitted or blank asks the API to issue the next number from the employee pattern. */
const EmployeeNoInputSchema = z.string().trim().max(40).optional();
const LegalNameSchema = z.string().trim().min(1).max(200);
const OptionalName = z.string().trim().min(1).max(200).nullable().optional();
const OptionalPhone = z.string().trim().min(1).max(40).nullable().optional();
const OptionalEmail = z.email().max(254).nullable().optional();

export const EmployeeAddressSchema = z.strictObject({
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).nullable(),
  municipality: z.string().trim().max(120).nullable(),
  district: z.string().trim().max(120).nullable(),
  province: z.string().trim().max(120).nullable(),
  country: z.string().trim().length(2),
});
export type EmployeeAddress = z.infer<typeof EmployeeAddressSchema>;

export const EmergencyContactSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  relationship: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(1).max(40),
});
export type EmergencyContact = z.infer<typeof EmergencyContactSchema>;

export const ListEmployeesQuerySchema = z.strictObject({
  q: searchParam,
  status: multi(EmployeeStatusSchema),
  departmentId: peopleId.optional(),
  positionId: peopleId.optional(),
  managerEmployeeId: peopleId.optional(),
  incomplete: z.literal('true').optional(),
  ...limitOffset({ max: 200, fallback: 50 }),
});
export type ListEmployeesQuery = z.infer<typeof ListEmployeesQuerySchema>;

export const EmployeeListItemDtoSchema = z.strictObject({
  id: peopleId,
  displayName: z.string(),
  positionTitle: z.string().nullable(),
  departmentId: peopleId.nullable(),
  departmentName: z.string().nullable(),
  manager: EmployeeRefDtoSchema.nullable(),
  status: EmployeeStatusSchema.optional(),
  employeeNo: z.string().optional(),
  userId: peopleId.nullable().optional(),
  recordComplete: z.boolean().optional(),
});
export type EmployeeListItemDto = z.infer<typeof EmployeeListItemDtoSchema>;

export const CreateEmployeeBodySchema = z.strictObject({
  employeeNo: EmployeeNoInputSchema,
  legalName: LegalNameSchema,
  preferredName: OptionalName,
  workEmail: OptionalEmail,
  workPhone: OptionalPhone,
  employmentType: EmploymentTypeSchema,
  joinDate: peopleDate.nullable().optional(),
  probationEndDate: peopleDate.nullable().optional(),
  gender: EmployeeGenderSchema.nullable().optional(),
  userId: peopleId.nullable().optional(),
});
export type CreateEmployeeBody = z.infer<typeof CreateEmployeeBodySchema>;

/** GET /v1/employees/next-number: the number the next employee would receive, without taking it. */
export const EmployeeNextNumberDtoSchema = z.strictObject({
  employeeNo: z.string(),
  pattern: z.string(),
});
export type EmployeeNextNumberDto = z.infer<typeof EmployeeNextNumberDtoSchema>;

export const UpdateEmployeeBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  employee: z.strictObject({
    employeeNo: EmployeeNoSchema.optional(),
    legalName: LegalNameSchema.optional(),
    preferredName: OptionalName,
    workEmail: OptionalEmail,
    workPhone: OptionalPhone,
    employmentType: EmploymentTypeSchema.optional(),
    joinDate: peopleDate.nullable().optional(),
    probationEndDate: peopleDate.nullable().optional(),
    confirmedOn: peopleDate.nullable().optional(),
    recordComplete: z.boolean().optional(),
  }),
});
export type UpdateEmployeeBody = z.infer<typeof UpdateEmployeeBodySchema>;

export const UpdateEmployeePersonalBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  personal: z.strictObject({
    gender: EmployeeGenderSchema.nullable().optional(),
    dateOfBirth: peopleDate.nullable().optional(),
    personalEmail: OptionalEmail,
    personalPhone: OptionalPhone,
    currentAddress: EmployeeAddressSchema.nullable().optional(),
    permanentAddress: EmployeeAddressSchema.nullable().optional(),
    emergencyContact: EmergencyContactSchema.nullable().optional(),
  }),
});
export type UpdateEmployeePersonalBody = z.infer<typeof UpdateEmployeePersonalBodySchema>;

export const EmployeeStatusMoveBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  reason: PeopleReasonSchema.optional(),
});
export type EmployeeStatusMoveBody = z.infer<typeof EmployeeStatusMoveBodySchema>;

export const RecordEmployeeExitBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  exitDate: peopleDate,
  exitReason: PeopleReasonSchema,
});
export type RecordEmployeeExitBody = z.infer<typeof RecordEmployeeExitBodySchema>;

export const RehireEmployeeBodySchema = z.strictObject({
  employeeNo: EmployeeNoSchema,
  joinDate: peopleDate,
  employmentType: EmploymentTypeSchema,
  linkUser: z.boolean(),
});
export type RehireEmployeeBody = z.infer<typeof RehireEmployeeBodySchema>;

export const LinkEmployeeUserBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  userId: peopleId,
});
export type LinkEmployeeUserBody = z.infer<typeof LinkEmployeeUserBodySchema>;

/** Query of `DELETE /v1/employees/:id/link-user`. */
export const UnlinkEmployeeUserQuerySchema = z.strictObject({
  expectedVersion: z.coerce.number().int().min(1),
});

export const SetEmployeeIdentifierBodySchema = z.strictObject({
  value: z.string().trim().min(1).max(60),
});
export type SetEmployeeIdentifierBody = z.infer<typeof SetEmployeeIdentifierBodySchema>;

export const EmployeeIdentifierDtoSchema = z.strictObject({
  kind: EmployeeIdentifierKindSchema,
  last4: z.string().nullable(),
  purged: z.boolean(),
  updatedAt: peopleDateTime,
});
export type EmployeeIdentifierDto = z.infer<typeof EmployeeIdentifierDtoSchema>;

export const CreateEmployeeBankAccountBodySchema = z.strictObject({
  bankName: z.string().trim().min(1).max(160),
  branch: z.string().trim().min(1).max(160).nullable().optional(),
  accountName: z.string().trim().min(1).max(200),
  accountNumber: z.string().trim().min(5).max(40),
  isPrimary: z.boolean(),
});
export type CreateEmployeeBankAccountBody = z.infer<typeof CreateEmployeeBankAccountBodySchema>;

export const EmployeeBankAccountDtoSchema = z.strictObject({
  id: peopleId,
  bankName: z.string(),
  branch: z.string().nullable(),
  accountName: z.string(),
  last4: z.string().nullable(),
  isPrimary: z.boolean(),
  status: EmployeeBankAccountStatusSchema,
  purged: z.boolean(),
  version: z.number().int(),
  createdAt: peopleDateTime,
});
export type EmployeeBankAccountDto = z.infer<typeof EmployeeBankAccountDtoSchema>;

export const RevealedValueDtoSchema = z.strictObject({ value: z.string() });
export type RevealedValueDto = z.infer<typeof RevealedValueDtoSchema>;

export const EmployeeDtoSchema = z.strictObject({
  // Directory group: always present.
  id: peopleId,
  displayName: z.string(),
  legalName: z.string(),
  preferredName: z.string().nullable(),
  positionTitle: z.string().nullable(),
  departmentId: peopleId.nullable(),
  departmentName: z.string().nullable(),
  manager: EmployeeRefDtoSchema.nullable(),
  // With employee.read over this record.
  employeeNo: z.string().optional(),
  userId: peopleId.nullable().optional(),
  workEmail: z.string().nullable().optional(),
  workPhone: z.string().nullable().optional(),
  employmentType: EmploymentTypeSchema.nullable().optional(),
  status: EmployeeStatusSchema.optional(),
  joinDate: peopleDate.nullable().optional(),
  probationEndDate: peopleDate.nullable().optional(),
  confirmedOn: peopleDate.nullable().optional(),
  exitDate: peopleDate.nullable().optional(),
  exitReason: z.string().nullable().optional(),
  suspendReason: z.string().nullable().optional(),
  recordComplete: z.boolean().optional(),
  previousEmployeeId: peopleId.nullable().optional(),
  loginActive: z.boolean().nullable().optional(),
  /** Set when an invite for this employee is waiting for approval (migration 0985). */
  pendingInviteRequestId: peopleId.nullable().optional(),
  departmentMismatch: z.boolean().optional(),
  version: z.number().int().optional(),
  updatedAt: peopleDateTime.optional(),
  // With employee.personal.read over this record.
  gender: EmployeeGenderSchema.nullable().optional(),
  dateOfBirth: peopleDate.nullable().optional(),
  personalEmail: z.string().nullable().optional(),
  personalPhone: z.string().nullable().optional(),
  currentAddress: EmployeeAddressSchema.nullable().optional(),
  permanentAddress: EmployeeAddressSchema.nullable().optional(),
  emergencyContact: EmergencyContactSchema.nullable().optional(),
  personalPurgedAt: peopleDateTime.nullable().optional(),
  // With employee.identifier.read over this record.
  identifiers: z.array(EmployeeIdentifierDtoSchema).optional(),
});
export type EmployeeDto = z.infer<typeof EmployeeDtoSchema>;
