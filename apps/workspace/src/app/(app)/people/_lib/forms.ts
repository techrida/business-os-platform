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

export function parseEmployeeForm(form: FormData): FormResult<CreateEmployeeBody> {
  throw new Error('not implemented');
}

export function parseEmployeeUpdateForm(form: FormData): FormResult<UpdateEmployeeBody> {
  throw new Error('not implemented');
}

export function parsePersonalForm(form: FormData): FormResult<UpdateEmployeePersonalBody> {
  throw new Error('not implemented');
}

export function parseExitForm(form: FormData): FormResult<RecordEmployeeExitBody> {
  throw new Error('not implemented');
}

export function parseRehireForm(form: FormData): FormResult<RehireEmployeeBody> {
  throw new Error('not implemented');
}

export function parseManagerForm(form: FormData): FormResult<CreateManagerAssignmentBody> {
  throw new Error('not implemented');
}

export function parsePositionForm(form: FormData): FormResult<CreatePositionAssignmentBody> {
  throw new Error('not implemented');
}

export function parseBankAccountForm(form: FormData): FormResult<CreateEmployeeBankAccountBody> {
  throw new Error('not implemented');
}
