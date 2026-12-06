// Employee record rules (P7 unit H02): pure, no database. Status moves, the exit day, the display name, the last
// four of an identity or account number, the AAD of the two sealed columns and the resource an `own` grant reaches.
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { EmployeeStatus } from '@bos/contracts';
import type { ResourceRef } from '../../platform/authz/principal';

export type EmployeeStatusMove = 'activate' | 'suspend' | 'resume' | 'exit' | 'rehire';

/** The states each move may start from (section 6a state table). */
export const EMPLOYEE_STATUS_MOVES: Readonly<
  Record<EmployeeStatusMove, readonly EmployeeStatus[]>
> = {
  activate: ['onboarding'],
  suspend: ['active'],
  resume: ['suspended'],
  exit: ['active', 'suspended'],
  rehire: ['exited'],
};

/** 409 `employee_status_invalid` unless `move` may start from `from`. */
export function assertStatusMove(move: EmployeeStatusMove, from: EmployeeStatus): void {
  throw new Error('not implemented');
}

/** `'exited'` once the exit date has passed; an exit dated today keeps the status until the next day. */
export function statusAfterExit(exitDate: string, today: string): 'exited' | null {
  throw new Error('not implemented');
}

/** The preferred name when set, else the legal name. */
export function displayNameOf(row: { legalName: string; preferredName: string | null }): string {
  throw new Error('not implemented');
}

/** The value as typed (trimmed) and its last four, ignoring spaces and hyphens. */
export function identifierLast4(raw: string): { value: string; last4: string } {
  throw new Error('not implemented');
}

/** The account number without spaces or hyphens, upper-cased; 400 unless 4 to 40 letters or digits. */
export function normalizeEmployeeAccountNumber(raw: string): { number: string; last4: string } {
  throw new Error('not implemented');
}

export const employeeIdentifierAad = (id: string): string => `employee_identifiers:${id}`;
export const employeeBankAccountAad = (id: string): string => `employee_bank_accounts:${id}`;

/** An `own` grant reaches exactly the record whose user_id is the caller; a record with no login only `all`. */
export function employeeResource(row: {
  tenantId: string;
  organizationId: string;
  userId: string | null;
}): ResourceRef {
  throw new Error('not implemented');
}
