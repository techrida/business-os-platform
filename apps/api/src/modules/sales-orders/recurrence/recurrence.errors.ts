// The refusals of recurring orders (P7 C21) and the clock token. A leaf file: it imports only @nestjs/common, so
// sales-orders.service.ts and recurrence.service.ts can both use it without a load cycle (a cycle would leave
// SALES_ORDERS_CLOCK undefined when its decorator runs). The codes are on C00's commercial allow-list.
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

/** Injection token for a test clock. */
export const RECURRENCE_CLOCK = Symbol('RECURRENCE_CLOCK');

export const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Sales order not found' });
export const noRecurrence = () =>
  new NotFoundException({ code: 'not_found', message: 'This order has no recurring billing' });
export const notDraft = () =>
  new ConflictException({
    code: 'sales_order_not_draft',
    message: 'Only a draft sales order can be changed this way.',
  });
export const notRecurring = () =>
  new ConflictException({
    code: 'not_a_recurring_order',
    message: 'This is not a recurring order.',
  });
export const totalMismatch = (expected: string, actual: string) =>
  new BadRequestException({
    code: 'recurrence_total_mismatch',
    message: 'The billing periods do not add up to the order total.',
    details: { expected, actual },
  });
export const ended = () =>
  new ConflictException({
    code: 'recurrence_ended',
    message: 'This recurring billing has ended.',
  });
export const renewalNotAllowed = () =>
  new ConflictException({
    code: 'renewal_not_allowed',
    message: 'This recurring order cannot be renewed now.',
  });
export const recurrenceRequired = () =>
  new BadRequestException({
    code: 'recurrence_required',
    message: 'A recurring order needs its billing periods.',
  });
export const staleRecurrence = () =>
  new ConflictException({
    code: 'conflict',
    message: 'This record was changed by someone else; reload it and try again',
  });
