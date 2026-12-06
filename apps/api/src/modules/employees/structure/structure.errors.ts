// Database refusals of the structure tables (P7 unit H03), as the 4xx answers of the routes. Every service write
// calls withTx inside `try` and maps here, outside the withTx call: the refusal surfaces when the statement runs.
import { BadRequestException, ConflictException } from '@nestjs/common';

/** The SQLSTATE and constraint under a driver or Drizzle wrapper (copy of master-data.service.ts:124-131). */
export function pgError(error: unknown): { code?: string; constraint?: string } {
  const e = error as { code?: unknown; constraint?: unknown; cause?: unknown } | null;
  const source = typeof e?.code === 'string' ? e : (e?.cause as typeof e);
  return {
    ...(typeof source?.code === 'string' ? { code: source.code } : {}),
    ...(typeof source?.constraint === 'string' ? { constraint: source.constraint } : {}),
  };
}

/** Re-throws a database refusal of this unit's tables as its 4xx; any other error unchanged. */
export function mapStructureDbError(error: unknown): never {
  const { code, constraint } = pgError(error);
  if (code === '23P01' && constraint?.endsWith('_no_overlap'))
    throw new ConflictException({
      code: 'assignment_overlap',
      message: 'These dates overlap another row of this person',
    });
  if (
    code === '23514' &&
    (constraint === 'employee_manager_assignments_loop_check' ||
      constraint === 'employee_manager_assignments_self_check')
  )
    throw new ConflictException({
      code: 'reporting_loop',
      message: 'This manager would create a loop in the reporting line',
    });
  if (code === '23514' && constraint?.endsWith('_dates_check'))
    throw new BadRequestException({
      code: 'bad_request',
      message: 'The end date is before the start date',
    });
  if (code === '23505' && constraint === 'positions_tenant_org_department_active_title_unique')
    throw new ConflictException({
      code: 'position_title_taken',
      message: 'This department already has an active position with this title',
    });
  throw error;
}
