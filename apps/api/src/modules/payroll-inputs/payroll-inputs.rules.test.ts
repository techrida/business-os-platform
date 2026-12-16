import { PEOPLE_ERROR_CODES } from '@bos/contracts';
import { BS_MONTH_NAMES_EN } from '@bos/locale';
import type { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  badRequest,
  creatorCannotApprove,
  documentNumberOf,
  forbidden,
  lineNotRecoverable,
  manualInputNotEditable,
  notFound,
  payrollInputsDbError,
  periodLabelOf,
  periodNotLocked,
  registerConflict,
  registerConsumed,
  registerExists,
  registerHasBlockers,
  registerLocked,
  secondPersonRequired,
} from './payroll-inputs.rules';

function body(error: unknown): { code?: string; message?: string } {
  return (error as HttpException).getResponse() as { code?: string; message?: string };
}

describe('payroll-input rules', () => {
  it('R1 error codes and messages', () => {
    const cases: [HttpException, string, string][] = [
      [periodNotLocked(), 'period_not_locked', 'Lock the attendance period first, then build.'],
      [registerExists(), 'register_exists', 'This period already has a register. Open it instead.'],
      [
        registerLocked(),
        'register_locked',
        'This register is locked. Ask to reopen it to change it.',
      ],
      [secondPersonRequired(), 'second_person_required', 'Someone else must lock this register.'],
      [
        registerConsumed(),
        'register_consumed',
        'Payroll has already used this register, so it cannot be reopened.',
      ],
      [
        manualInputNotEditable(),
        'manual_input_not_editable',
        'Only a draft manual input can be changed.',
      ],
      [
        creatorCannotApprove(),
        'creator_cannot_approve',
        'Someone other than the person who entered it must approve it.',
      ],
      [
        lineNotRecoverable(),
        'line_not_recoverable',
        'Only an advance recovery line can be marked as recovered.',
      ],
      [registerConflict('Some conflict.'), 'conflict', 'Some conflict.'],
      [notFound('Manual input'), 'not_found', 'Manual input not found'],
      [badRequest('Bad.'), 'bad_request', 'Bad.'],
      [forbidden('No.'), 'forbidden', 'No.'],
    ];
    for (const [error, code, message] of cases) {
      expect(body(error)).toMatchObject({ code, message });
    }
    expect(body(registerHasBlockers(1)).message).toBe('Clear or waive the blocker before locking.');
    expect(body(registerHasBlockers(3)).message).toBe(
      'Clear or waive the 3 blockers before locking.',
    );
    const codes = Object.keys(PEOPLE_ERROR_CODES);
    for (const [, code] of cases) {
      if (
        code === 'conflict' ||
        code === 'not_found' ||
        code === 'bad_request' ||
        code === 'forbidden'
      )
        continue;
      expect(codes).toContain(code);
    }
  });

  it('R2 database errors map to codes; labels', () => {
    expect(
      body(
        payrollInputsDbError({
          code: '23514',
          constraint: 'payroll_input_lines_locked_check',
        }),
      ),
    ).toMatchObject({ code: 'register_locked' });
    expect(
      body(
        payrollInputsDbError({
          code: '23514',
          constraint: 'payroll_manual_inputs_sod_check',
        }),
      ),
    ).toMatchObject({ code: 'creator_cannot_approve' });
    expect(
      body(
        payrollInputsDbError({
          code: '23505',
          constraint: 'payroll_input_registers_one_live_per_period',
        }),
      ),
    ).toMatchObject({ code: 'register_exists' });
    expect(body(payrollInputsDbError({ code: '23503' }))).toMatchObject({ code: 'bad_request' });
    expect(payrollInputsDbError(new Error('x'))).toBeNull();
    expect(periodLabelOf(2083, 8)).toBe(`Mangsir 2083`);
    expect(periodLabelOf(2083, 8)).toBe(`${BS_MONTH_NAMES_EN[7]} 2083`);
    expect(documentNumberOf('Mangsir 2083', 2)).toBe('Mangsir 2083, version 2');
  });
});
