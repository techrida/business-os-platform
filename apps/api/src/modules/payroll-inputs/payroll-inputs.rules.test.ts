import { PEOPLE_ERROR_CODES } from '@bos/contracts';
import { BS_MONTH_NAMES_EN } from '@bos/locale';
import type { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  creatorCannotApprove,
  documentNumberOf,
  lineNotRecoverable,
  manualInputNotEditable,
  payrollInputsDbError,
  periodLabelOf,
  periodNotLocked,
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
  it('R1 domain error factories use registered codes and pluralize blockers', () => {
    const codes = Object.keys(PEOPLE_ERROR_CODES);
    for (const error of [
      periodNotLocked(),
      registerExists(),
      registerLocked(),
      secondPersonRequired(),
      registerConsumed(),
      manualInputNotEditable(),
      creatorCannotApprove(),
      lineNotRecoverable(),
    ]) {
      expect(codes).toContain(body(error).code);
    }
    expect(body(registerHasBlockers(1)).message).toBe('Clear or waive the blocker before locking.');
    expect(body(registerHasBlockers(3)).message).toBe(
      'Clear or waive the 3 blockers before locking.',
    );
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
