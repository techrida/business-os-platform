// The work calendar of each entity (P7 unit H09; US-509): which days are working days, weekend rules over time, and
// the change listeners other units register. Holidays live in HolidaysService; both share the default calendar.
import type {
  CalendarDayDto,
  CalendarRangeQuery,
  PutWeekendRuleBody,
  WeekendRuleDto,
  WorkingDaysDto,
  WorkingDaysQuery,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxOptions, TxScope } from '../../platform/db/tx';
import { WorkCalendarCaller } from './work-calendar.caller';

export interface CalendarDay {
  date: string;
  kind: 'workday' | 'half_day' | 'weekend' | 'holiday';
  holidayName: string | null;
  published: boolean;
}
export interface WorkingDayCount {
  days: string;
  skipped: { date: string; kind: 'weekend' | 'holiday' | 'half_day'; name: string | null }[];
  unpublishedBsYears: number[];
}
export interface WorkCalendarChange {
  kind: 'holiday' | 'weekend_rule';
  from: string;
  to: string | null;
}
export interface WorkCalendarChangeListener {
  key: string;
  onCalendarChanged(tx: DbTransaction, scope: TxScope, change: WorkCalendarChange): Promise<void>;
}
/** Gives the gender of an employee for audience holidays. Registered by H11 (section 16). */
export interface EmployeeGenderLookup {
  genderOf(tx: DbTransaction, scope: TxScope, employeeId: string): Promise<string | null>;
}

export const READ_TX: TxOptions = { audit: 'lazy' };

type DayPart = 'full' | 'first_half' | 'second_half';

@Injectable()
export class WorkCalendarService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: WorkCalendarCaller,
  ) {}

  daysBetween(_tx: DbTransaction, _scope: TxScope, _from: string, _to: string, _employeeId?: string): Promise<CalendarDay[]> {
    throw new Error('not implemented');
  }

  workingDaysBetween(
    _tx: DbTransaction,
    _scope: TxScope,
    _from: string,
    _to: string,
    _options?: { employeeId?: string; fromPart?: DayPart; toPart?: DayPart; countNonWorkingDays?: boolean },
  ): Promise<WorkingDayCount> {
    throw new Error('not implemented');
  }

  ensureDefaultCalendar(_tx: DbTransaction, _scope: TxScope): Promise<string> {
    throw new Error('not implemented');
  }

  registerChangeListener(_listener: WorkCalendarChangeListener): void {
    throw new Error('not implemented');
  }

  registerGenderLookup(_lookup: EmployeeGenderLookup): void {
    throw new Error('not implemented');
  }

  defaultCalendarId(_tx: DbTransaction, _scope: TxScope): Promise<string | null> {
    throw new Error('not implemented');
  }

  notifyChange(_tx: DbTransaction, _scope: TxScope, _change: WorkCalendarChange): Promise<void> {
    throw new Error('not implemented');
  }

  days(_query: CalendarRangeQuery): Promise<CalendarDayDto[]> {
    throw new Error('not implemented');
  }

  workingDays(_query: WorkingDaysQuery): Promise<WorkingDaysDto> {
    throw new Error('not implemented');
  }

  listWeekendRules(): Promise<WeekendRuleDto[]> {
    throw new Error('not implemented');
  }

  putWeekendRule(_body: PutWeekendRuleBody): Promise<WeekendRuleDto[]> {
    throw new Error('not implemented');
  }
}
