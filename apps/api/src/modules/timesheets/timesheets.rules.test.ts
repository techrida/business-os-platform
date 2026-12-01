import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { timesheetDbError } from './timesheets.rules';

describe.each(['direct', 'wrapped'] as const)('timesheetDbError (%s)', (shape) => {
  const input = (error: unknown) => (shape === 'direct' ? error : { cause: error });

  it.each([
    {
      constraint: 'timesheet_entries_approvers_check',
      code: '23514',
      exception: ForbiddenException,
      status: 403,
      body: {
        code: 'forbidden',
        reason: 'separation_of_duties',
        message:
          'The two approvals of a timesheet entry need two different people, neither of them its own',
      },
    },
    {
      constraint: 'timesheet_entries_transition_check',
      code: '23514',
      exception: ConflictException,
      status: 409,
      body: {
        code: 'conflict',
        message: 'The timesheet entry cannot move to that status from its current one',
      },
    },
    {
      constraint: 'timesheet_entries_locked_check',
      code: '23514',
      exception: ConflictException,
      status: 409,
      body: {
        code: 'conflict',
        message:
          'A submitted timesheet entry is locked; only a draft or returned entry can be changed',
      },
    },
    {
      constraint: 'timesheet_entries_immutable_check',
      code: '23514',
      exception: ConflictException,
      status: 409,
      body: { code: 'conflict', message: 'An approved timesheet entry never changes' },
    },
    {
      constraint: 'timesheet_entries_cost_rate_check',
      code: '23514',
      exception: ConflictException,
      status: 409,
      body: {
        code: 'conflict',
        message:
          'The cost rate in force on the work date changed; reload and approve the entry again',
      },
    },
    {
      constraint: 'employee_cost_rates_dates_check',
      code: '23514',
      exception: ConflictException,
      status: 409,
      body: { code: 'conflict', message: 'A cost rate cannot end before it starts' },
    },
    {
      constraint: 'employee_cost_rates_rates_check',
      code: '23514',
      exception: BadRequestException,
      status: 400,
      body: {
        code: 'bad_request',
        message: 'The hourly rate, and the day rate when given, must be above zero',
      },
    },
    {
      constraint: 'employee_cost_rates_billable_rates_check',
      code: '23514',
      exception: BadRequestException,
      status: 400,
      body: { code: 'bad_request', message: 'A billable rate cannot be negative' },
    },
    {
      constraint: 'employee_cost_rates_tenant_org_user_from_unique',
      code: '23505',
      exception: ConflictException,
      status: 409,
      body: { code: 'conflict', message: 'This person already has a cost rate from that date' },
    },
  ])('maps $constraint', ({ constraint, code, exception, status, body }) => {
    const result = timesheetDbError(input({ code, constraint }));
    expect(result).toBeInstanceOf(exception);
    expect(result?.getStatus()).toBe(status);
    expect(result?.getResponse()).toEqual(body);
  });

  it('ignores unknown constraints', () => {
    expect(timesheetDbError(input({ code: '23514', constraint: 'unknown_check' }))).toBeUndefined();
  });

  it('ignores ordinary errors', () => {
    expect(timesheetDbError(input(new Error('x')))).toBeUndefined();
  });
});
