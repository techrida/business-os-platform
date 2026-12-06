// Employee record rules (P7 unit H02, section 8c): pure functions, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/employees/employees.rules.test.ts
import { BadRequestException, ConflictException, type HttpException } from '@nestjs/common';
import { EMPLOYEE_STATUSES, type EmployeeStatus } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  assertStatusMove,
  EMPLOYEE_STATUS_MOVES,
  type EmployeeStatusMove,
  statusAfterExit,
  displayNameOf,
  identifierLast4,
  normalizeEmployeeAccountNumber,
} from './employees.rules';

/** The error `fn` throws, or undefined when it returns. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}

const ALLOWED: ReadonlySet<string> = new Set([
  'activate:onboarding',
  'suspend:active',
  'resume:suspended',
  'exit:active',
  'exit:suspended',
  'rehire:exited',
]);

const PAIRS = (Object.keys(EMPLOYEE_STATUS_MOVES) as EmployeeStatusMove[]).flatMap((move) =>
  EMPLOYEE_STATUSES.map((from): [EmployeeStatusMove, EmployeeStatus] => [move, from]),
);

describe('employees.rules', () => {
  it('R1 covers the 5 moves x 4 states with 6 allowed pairs', () => {
    expect(PAIRS).toHaveLength(20);
    expect(PAIRS.filter(([move, from]) => ALLOWED.has(`${move}:${from}`))).toHaveLength(6);
  });

  it.each(PAIRS)(
    'R1 each status move starts only from the states of the table: %s from %s',
    (move, from) => {
      const error = thrown(() => assertStatusMove(move, from));
      if (ALLOWED.has(`${move}:${from}`)) {
        expect(error).toBeUndefined();
      } else {
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as HttpException).getResponse()).toMatchObject({
          code: 'employee_status_invalid',
        });
      }
    },
  );

  it('R2 an exit takes effect the day after the exit date', () => {
    expect(statusAfterExit('2026-12-01', '2026-12-02')).toBe('exited');
    expect(statusAfterExit('2026-12-02', '2026-12-02')).toBeNull();
    expect(statusAfterExit('2026-12-03', '2026-12-02')).toBeNull();
  });

  it('R3 the display name is the preferred name when set', () => {
    expect(displayNameOf({ legalName: 'Anita Break', preferredName: 'Ani' })).toBe('Ani');
    expect(displayNameOf({ legalName: 'Anita Break', preferredName: '  ' })).toBe('Anita Break');
    expect(displayNameOf({ legalName: 'Anita Break', preferredName: null })).toBe('Anita Break');
  });

  it('R4 the last four of an identity number ignore spaces and hyphens', () => {
    expect(identifierLast4(' 12-01-74-12345 ')).toEqual({ value: '12-01-74-12345', last4: '2345' });
    expect(identifierLast4('ab1')).toEqual({ value: 'ab1', last4: 'AB1' });
  });

  it('R5 an account number is cleaned and checked', () => {
    expect(normalizeEmployeeAccountNumber('0012 3456-7890')).toEqual({
      number: '001234567890',
      last4: '7890',
    });
    for (const raw of ['12', '12#4']) {
      const error = thrown(() => normalizeEmployeeAccountNumber(raw));
      expect(error, raw).toBeInstanceOf(BadRequestException);
      expect((error as HttpException).getStatus()).toBe(400);
    }
  });
});
