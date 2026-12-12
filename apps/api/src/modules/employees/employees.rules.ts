// Employee record rules (P7 unit H02): pure, no database. Status moves, the exit day, the display name, the last
// four of an identity or account number, the AAD of the two sealed columns and the resource an `own` grant reaches.
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { EmployeeStatus } from '@bos/contracts';
import type { ResourceRef } from '../../platform/authz/principal';
import type { RecordReaders } from '../../platform/authz/record-reach';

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
  if (EMPLOYEE_STATUS_MOVES[move].includes(from)) return;
  throw new ConflictException({
    code: 'employee_status_invalid',
    message: `This employee cannot be moved from ${from} that way`,
  });
}

/** `'exited'` once the exit date has passed; an exit dated today keeps the status until the next day. */
export function statusAfterExit(exitDate: string, today: string): 'exited' | null {
  return exitDate < today ? 'exited' : null;
}

/** The preferred name when set, else the legal name. */
export function displayNameOf(row: { legalName: string; preferredName: string | null }): string {
  const preferred = row.preferredName?.trim();
  return preferred ? preferred : row.legalName;
}

/**
 * The value as typed (trimmed) and its last four letters or digits. Only A-Z, a-z, 0-9, their full-width forms
 * and Devanagari digits count; every other character, invisible ones and symbols such as '№' included, is dropped
 * first. NFKC then folds the full-width forms to ASCII one for one, and each kept character upper-cases to one
 * UTF-16 unit. 400 under 5 of them: the last four would be the whole number, shown without step-up and kept in the
 * audit trail.
 */
export function identifierLast4(raw: string): { value: string; last4: string } {
  const value = raw.trim();
  const compact = value
    .replace(/[^0-9A-Za-z\u0966-\u096F\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]+/g, '')
    .normalize('NFKC')
    .toUpperCase();
  if (compact.length < 5) {
    throw new BadRequestException({
      code: 'bad_request',
      message: 'The number must have at least 5 letters or digits',
    });
  }
  return { value, last4: compact.slice(-4) };
}

/** The account number without spaces or hyphens, upper-cased; 400 unless 5 to 40 letters or digits (as above). */
export function normalizeEmployeeAccountNumber(raw: string): { number: string; last4: string } {
  const number = raw.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[0-9A-Z]{5,40}$/.test(number)) {
    throw new BadRequestException({
      code: 'bad_request',
      message: 'The account number must be 5 to 40 letters or digits',
    });
  }
  return { number, last4: number.slice(-4) };
}

export const employeeIdentifierAad = (id: string): string => `employee_identifiers:${id}`;
export const employeeBankAccountAad = (id: string): string => `employee_bank_accounts:${id}`;

/** An `own` grant reaches exactly the record whose user_id is the caller; a record with no login only `all`. */
export function employeeResource(
  row: { tenantId: string; organizationId: string; userId: string | null },
  readers?: RecordReaders,
): ResourceRef {
  return {
    tenantId: row.tenantId,
    organizationId: row.organizationId,
    ownerUserId: row.userId,
    ...(readers?.managerUserIds !== undefined ? { managerUserIds: readers.managerUserIds } : {}),
  };
}
