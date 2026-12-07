// The refusals of project billing rates and the billable-time read (P7 C22). The codes are on C00's commercial
// allow-list (packages/contracts/src/commercial-errors.ts), so the error filter keeps them.
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import { pgErrorCode } from '../../../platform/db/busy';

export const notFound = (what: 'Project' | 'Billing rate') =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });
export const notAProjectMember = () =>
  new BadRequestException({
    code: 'not_a_project_member',
    message: 'That person is not on this project',
  });
export const billingRateOverlap = () =>
  new ConflictException({
    code: 'billing_rate_overlap',
    message: 'This person already has a rate on this project for some of these dates; end it first',
  });
export const billingRateEnded = () =>
  new ConflictException({ code: 'billing_rate_ended', message: 'This rate has already ended' });
export const endBeforeStart = () =>
  new BadRequestException({
    code: 'bad_request',
    message: 'The end date is before the rate starts',
  });
export const notATimeMaterialOrder = () =>
  new ConflictException({
    code: 'not_a_time_material_order',
    message: "This project's order is not billed on time and materials",
  });

/** The pg error's constraint name, also through drizzle's wrapper. */
function pgConstraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const { constraint, cause } = current as { constraint?: unknown; cause?: unknown };
    if (typeof constraint === 'string') return constraint;
    current = cause;
  }
  return undefined;
}

/** Turns the 23P01 of project_billing_rates_no_overlap into the 409; returns undefined for any other error. */
export function billingRateDbError(error: unknown): ConflictException | undefined {
  if (
    pgErrorCode(error) === '23P01' &&
    pgConstraintOf(error) === 'project_billing_rates_no_overlap'
  ) {
    return billingRateOverlap();
  }
  return undefined;
}
