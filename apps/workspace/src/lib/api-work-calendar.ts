import 'server-only';

import type {
  CalendarDayDto,
  CalendarRangeQuery,
  CreateHolidayBody,
  HolidayDto,
  HolidayYearDto,
  PutWeekendRuleBody,
  UpdateHolidayBody,
  WeekendRuleDto,
  WorkingDaysDto,
  WorkingDaysQuery,
} from '@bos/contracts';

import type { Session } from './session';

export function getCalendarDays(_session: Session, _range: CalendarRangeQuery): Promise<CalendarDayDto[]> {
  throw new Error('not implemented');
}
export function getWorkingDays(_session: Session, _query: WorkingDaysQuery): Promise<WorkingDaysDto> {
  throw new Error('not implemented');
}
export function listWeekendRules(_session: Session): Promise<WeekendRuleDto[]> {
  throw new Error('not implemented');
}
export function putWeekendRule(_session: Session, _body: PutWeekendRuleBody): Promise<WeekendRuleDto[]> {
  throw new Error('not implemented');
}
export function getHolidayYear(_session: Session, _bsYear: number): Promise<HolidayYearDto> {
  throw new Error('not implemented');
}
export function createHoliday(_session: Session, _body: CreateHolidayBody, _idempotencyKey: string): Promise<HolidayDto> {
  throw new Error('not implemented');
}
export function updateHoliday(_session: Session, _id: string, _body: UpdateHolidayBody): Promise<HolidayDto> {
  throw new Error('not implemented');
}
export function deleteHoliday(_session: Session, _id: string, _expectedVersion: number): Promise<void> {
  throw new Error('not implemented');
}
export function publishHolidayYear(_session: Session, _bsYear: number): Promise<HolidayYearDto> {
  throw new Error('not implemented');
}
