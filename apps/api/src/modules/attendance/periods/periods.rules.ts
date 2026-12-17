import { BS_MONTH_NAMES_EN } from '@bos/locale';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

export const BS_YEAR_MIN = 2000;
export const BS_YEAR_MAX = 2090;

export function periodLabel(bsYear: number, bsMonth: number): string {
  return `${BS_MONTH_NAMES_EN[bsMonth - 1]} ${bsYear}`;
}

export function periodNotFound(): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: 'Attendance period not found' });
}

export function periodAlreadyLocked(): ConflictException {
  return new ConflictException({
    code: 'period_locked',
    message: 'This period is already locked.',
  });
}

export function periodNotEnded(): ConflictException {
  return new ConflictException({
    code: 'period_not_ended',
    message: 'This period has not ended yet. Lock it after its last day.',
  });
}

export function periodDaysQueued(): ConflictException {
  return new ConflictException({
    code: 'period_days_queued',
    message: 'Some days of this period are still being recalculated. Try again in 15 minutes.',
  });
}

export function periodNotLocked(): ConflictException {
  return new ConflictException({
    code: 'period_not_locked',
    message: 'This period is open. There is nothing to reopen.',
  });
}

export function reopenAlreadyRequested(): ConflictException {
  return new ConflictException({
    code: 'reopen_already_requested',
    message: 'A request to reopen this period is already waiting for approval.',
  });
}

export function badPeriodYear(): BadRequestException {
  return new BadRequestException({
    code: 'bad_request',
    message: 'Choose a year from 2000 to 2090.',
  });
}

export function noReopenApprover(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'NO_ELIGIBLE_APPROVER',
    message:
      'Nobody can approve reopening this period yet. Ask an administrator to check the approvers.',
  });
}

export function forbidden(): ForbiddenException {
  return new ForbiddenException({
    code: 'forbidden',
    message: 'Forbidden',
    reason: 'no_permission',
  });
}
