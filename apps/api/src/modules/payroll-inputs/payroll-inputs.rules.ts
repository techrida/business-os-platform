// Pure pieces of the payroll-input register (P7 H23): the API error shapes, the database-error mapping and the
// register labels. No I/O.
import { BS_MONTH_NAMES_EN } from '@bos/locale';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { pgError } from '../invoices/invoice-support';

export function periodNotLocked(): ConflictException {
  return new ConflictException({
    code: 'period_not_locked',
    message: 'Lock the attendance period first, then build.',
  });
}

export function registerExists(): ConflictException {
  return new ConflictException({
    code: 'register_exists',
    message: 'This period already has a register. Open it instead.',
  });
}

export function registerLocked(): ConflictException {
  return new ConflictException({
    code: 'register_locked',
    message: 'This register is locked. Ask to reopen it to change it.',
  });
}

export function registerHasBlockers(count: number): ConflictException {
  return new ConflictException({
    code: 'register_has_blockers',
    message: `Clear or waive the ${count === 1 ? 'blocker' : `${count} blockers`} before locking.`,
  });
}

export function secondPersonRequired(): ConflictException {
  return new ConflictException({
    code: 'second_person_required',
    message: 'Someone else must lock this register.',
  });
}

export function registerConsumed(): ConflictException {
  return new ConflictException({
    code: 'register_consumed',
    message: 'Payroll has already used this register, so it cannot be reopened.',
  });
}

export function manualInputNotEditable(): ConflictException {
  return new ConflictException({
    code: 'manual_input_not_editable',
    message: 'Only a draft manual input can be changed.',
  });
}

export function creatorCannotApprove(): ConflictException {
  return new ConflictException({
    code: 'creator_cannot_approve',
    message: 'Someone other than the person who entered it must approve it.',
  });
}

export function lineNotRecoverable(): ConflictException {
  return new ConflictException({
    code: 'line_not_recoverable',
    message: 'Only an advance recovery line can be marked as recovered.',
  });
}

export function registerConflict(message: string): ConflictException {
  return new ConflictException({ code: 'conflict', message });
}

export const notFound = (what: string): NotFoundException =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });

export const badRequest = (message: string): BadRequestException =>
  new BadRequestException({ code: 'bad_request', message });

export const forbidden = (message: string): ForbiddenException =>
  new ForbiddenException({ code: 'forbidden', reason: 'no_permission', message });

export function payrollInputsDbError(error: unknown): Error | null {
  const e = pgError(error);
  if (e === undefined) return null;
  if (e.code === '23514') {
    if (
      e.constraint === 'payroll_input_registers_frozen_check' ||
      e.constraint === 'payroll_input_lines_locked_check' ||
      e.constraint === 'payroll_input_exceptions_locked_check'
    ) {
      return registerLocked();
    }
    if (e.constraint === 'payroll_manual_inputs_sod_check') return creatorCannotApprove();
    return badRequest('The values break a rule of this record.');
  }
  if (
    e.code === '23505' &&
    (e.constraint === 'payroll_input_registers_one_live_per_period' ||
      e.constraint === 'payroll_input_registers_tenant_org_period_version_unique')
  ) {
    return registerExists();
  }
  if (e.code === '23503') return badRequest('A linked record does not exist in this company.');
  return null;
}

export function periodLabelOf(bsYear: number, bsMonth: number): string {
  return `${BS_MONTH_NAMES_EN[bsMonth - 1]} ${bsYear}`;
}

export function documentNumberOf(periodLabel: string, versionNo: number): string {
  return `${periodLabel}, version ${versionNo}`;
}

export const REGISTER_REOPEN_LISTENER_KEY = 'payroll_inputs.register';
