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
import { holidayYears, holidays, scoped, workCalendars, workCalendarWeekendRules } from '@bos/db';
import {
  classifyDay,
  countWorkingDays,
  holidayFor,
  nextDay,
  type HolidayInput,
  type WeekendRule,
} from '@bos/people-rules';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, asc, between, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';

import { DB, type Db } from '../../platform/db/db.module';
import { withTx, type DbTransaction, type TxOptions, type TxScope } from '../../platform/db/tx';
import { WorkCalendarCaller } from './work-calendar.caller';
import {
  assertRange,
  bsLabelOf,
  bsYearOf,
  DEFAULT_CALENDAR_NAME,
  DEFAULT_WEEKEND_RULE,
  normalizeWeekendDays,
  previousDay,
} from './work-calendar.rules';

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
type RuleRow = typeof workCalendarWeekendRules.$inferSelect;

interface CalendarInputs {
  calendarId: string | null;
  rules: WeekendRule[];
  holidays: HolidayInput[];
  published: Set<number>;
}

function toRuleDto(row: RuleRow): WeekendRuleDto {
  return {
    id: row.id,
    calendarId: row.calendarId,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    weekendDays: row.weekendDays,
    halfDays: row.halfDays,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    confirmed: row.confirmedAt !== null,
  };
}

const sameDays = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((day, i) => day === b[i]);

@Injectable()
export class WorkCalendarService {
  private readonly listeners = new Map<string, WorkCalendarChangeListener>();
  private genderLookup: EmployeeGenderLookup | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: WorkCalendarCaller,
  ) {}

  // ------------------------------------------------------------------ for other units (the caller opens the tx)

  async daysBetween(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
    employeeId?: string,
  ): Promise<CalendarDay[]> {
    assertRange(from, to);
    const gender = await this.genderFor(tx, scope, employeeId);
    const inputs = await this.loadInputs(tx, scope, from, to);
    const days: CalendarDay[] = [];
    for (let d = from; d <= to; d = nextDay(d)) {
      days.push({
        date: d,
        kind: classifyDay(d, inputs.rules, inputs.holidays, gender),
        holidayName: holidayFor(d, inputs.holidays, gender)?.name ?? null,
        published: inputs.published.has(bsYearOf(d)),
      });
    }
    return days;
  }

  async workingDaysBetween(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
    options: {
      employeeId?: string;
      fromPart?: DayPart;
      toPart?: DayPart;
      countNonWorkingDays?: boolean;
    } = {},
  ): Promise<WorkingDayCount> {
    assertRange(from, to);
    const gender = await this.genderFor(tx, scope, options.employeeId);
    const inputs = await this.loadInputs(tx, scope, from, to);
    const result = countWorkingDays({
      from,
      to,
      fromPart: options.fromPart ?? 'full',
      toPart: options.toPart ?? 'full',
      rules: inputs.rules,
      holidays: inputs.holidays,
      gender,
      countNonWorkingDays: options.countNonWorkingDays ?? false,
    });
    const unpublishedBsYears: number[] = [];
    for (let year = bsYearOf(from); year <= bsYearOf(to); year += 1) {
      if (!inputs.published.has(year)) unpublishedBsYears.push(year);
    }
    return { days: result.days, skipped: result.skipped, unpublishedBsYears };
  }

  async ensureDefaultCalendar(tx: DbTransaction, scope: TxScope): Promise<string> {
    const existing = await this.defaultCalendarId(tx, scope);
    if (existing !== null) return existing;
    // The partial unique index work_calendars_one_default_per_entity stops a second default when two requests race.
    const [created] = await tx
      .insert(workCalendars)
      .values(scoped(scope).values({ name: DEFAULT_CALENDAR_NAME, isDefault: true }))
      .onConflictDoNothing()
      .returning({ id: workCalendars.id });
    if (created === undefined) {
      const winner = await this.defaultCalendarId(tx, scope);
      if (winner === null)
        throw new Error('work calendar: the default calendar vanished after a conflict');
      return winner;
    }
    await tx.insert(workCalendarWeekendRules).values(
      scoped(scope).values({
        calendarId: created.id,
        effectiveFrom: DEFAULT_WEEKEND_RULE.effectiveFrom,
        effectiveTo: null,
        weekendDays: [6],
        halfDays: [],
      }),
    );
    return created.id;
  }

  registerChangeListener(listener: WorkCalendarChangeListener): void {
    if (this.listeners.has(listener.key))
      throw new Error(`work calendar listener already registered: ${listener.key}`);
    this.listeners.set(listener.key, listener);
  }

  registerGenderLookup(lookup: EmployeeGenderLookup): void {
    if (this.genderLookup !== null)
      throw new Error('work calendar gender lookup already registered');
    this.genderLookup = lookup;
  }

  // ------------------------------------------------------------------ for HolidaysService

  async defaultCalendarId(tx: DbTransaction, scope: TxScope): Promise<string | null> {
    const [row] = await tx
      .select({ id: workCalendars.id })
      .from(workCalendars)
      .where(scoped(scope).where(workCalendars, eq(workCalendars.isDefault, true)));
    return row?.id ?? null;
  }

  /** Runs every listener in key order inside the caller's transaction; one that throws rolls the whole change back. */
  async notifyChange(tx: DbTransaction, scope: TxScope, change: WorkCalendarChange): Promise<void> {
    for (const key of [...this.listeners.keys()].sort()) {
      await this.listeners.get(key)?.onCalendarChanged(tx, scope, change);
    }
  }

  // ------------------------------------------------------------------ routes

  async days(query: CalendarRangeQuery): Promise<CalendarDayDto[]> {
    const { scope, actor } = this.caller.current();
    const days = await withTx(
      this.db,
      scope,
      actor,
      (tx) => this.daysBetween(tx, scope, query.from, query.to),
      READ_TX,
    );
    return days.map((day) => ({ ...day, bs: bsLabelOf(day.date) }));
  }

  workingDays(query: WorkingDaysQuery): Promise<WorkingDaysDto> {
    const { scope, actor } = this.caller.current();
    const options: { employeeId?: string; fromPart?: DayPart; toPart?: DayPart } = {};
    if (query.employeeId !== undefined) options.employeeId = query.employeeId;
    if (query.fromPart !== undefined) options.fromPart = query.fromPart;
    if (query.toPart !== undefined) options.toPart = query.toPart;
    return withTx(
      this.db,
      scope,
      actor,
      (tx) => this.workingDaysBetween(tx, scope, query.from, query.to, options),
      READ_TX,
    );
  }

  listWeekendRules(): Promise<WeekendRuleDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const calendarId = await this.defaultCalendarId(tx, scope);
        return calendarId === null
          ? []
          : (await this.rulesOf(tx, scope, calendarId)).map(toRuleDto);
      },
      READ_TX,
    );
  }

  putWeekendRule(body: PutWeekendRuleBody): Promise<WeekendRuleDto[]> {
    const { weekendDays, halfDays } = normalizeWeekendDays(body);
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const calendarId = await this.ensureDefaultCalendar(tx, scope);
      // The calendar row lock serialises two saves.
      await tx
        .select({ id: workCalendars.id })
        .from(workCalendars)
        .where(scoped(scope).where(workCalendars, eq(workCalendars.id, calendarId)))
        .for('update');
      const rules = await this.rulesOf(tx, scope, calendarId);
      const latest = rules.at(-1);
      if (
        latest !== undefined &&
        latest.effectiveFrom === body.effectiveFrom &&
        latest.confirmedAt !== null &&
        sameDays(latest.weekendDays, weekendDays) &&
        sameDays(latest.halfDays, halfDays)
      ) {
        return rules.map(toRuleDto);
      }
      if (rules.some((rule) => rule.effectiveFrom >= body.effectiveFrom)) {
        throw new ConflictException({
          code: 'conflict',
          message: 'A weekend rule already starts on or after this date; choose a later date',
        });
      }
      // Only the open rule is ever closed; a closed rule is never edited.
      const t = workCalendarWeekendRules;
      await tx
        .update(t)
        .set({
          effectiveTo: previousDay(body.effectiveFrom),
          version: sql`${t.version} + 1`,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(t, and(eq(t.calendarId, calendarId), isNull(t.effectiveTo))));
      await tx.insert(t).values(
        scoped(scope).values({
          calendarId,
          effectiveFrom: body.effectiveFrom,
          effectiveTo: null,
          weekendDays,
          halfDays,
          confirmedAt: new Date(),
          createdBy: actor.id,
        }),
      );
      await this.notifyChange(tx, scope, {
        kind: 'weekend_rule',
        from: body.effectiveFrom,
        to: null,
      });
      return (await this.rulesOf(tx, scope, calendarId)).map(toRuleDto);
    });
  }

  // ------------------------------------------------------------------ private

  private async rulesOf(tx: DbTransaction, scope: TxScope, calendarId: string): Promise<RuleRow[]> {
    const t = workCalendarWeekendRules;
    return await tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, eq(t.calendarId, calendarId)))
      .orderBy(asc(t.effectiveFrom));
  }

  private async loadInputs(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<CalendarInputs> {
    const calendarId = await this.defaultCalendarId(tx, scope);
    if (calendarId === null) {
      return {
        calendarId: null,
        rules: [DEFAULT_WEEKEND_RULE],
        holidays: [],
        published: new Set(),
      };
    }
    const r = workCalendarWeekendRules;
    const ruleRows = await tx
      .select()
      .from(r)
      .where(
        scoped(scope).where(
          r,
          and(
            eq(r.calendarId, calendarId),
            lte(r.effectiveFrom, to),
            or(isNull(r.effectiveTo), gte(r.effectiveTo, from)),
          ),
        ),
      );
    const h = holidays;
    const holidayRows = await tx
      .select()
      .from(h)
      .where(
        scoped(scope).where(h, and(eq(h.calendarId, calendarId), between(h.holidayDate, from, to))),
      )
      .orderBy(asc(h.holidayDate), asc(h.audience));
    const y = holidayYears;
    const yearRows = await tx
      .select({ bsYear: y.bsYear })
      .from(y)
      .where(
        scoped(scope).where(
          y,
          and(
            eq(y.calendarId, calendarId),
            eq(y.status, 'published'),
            between(y.bsYear, bsYearOf(from), bsYearOf(to)),
          ),
        ),
      );
    return {
      calendarId,
      rules: ruleRows.map((row) => ({
        effectiveFrom: row.effectiveFrom,
        effectiveTo: row.effectiveTo,
        weekendDays: row.weekendDays,
        halfDays: row.halfDays,
      })),
      holidays: holidayRows.map((row) => ({
        date: row.holidayDate,
        name: row.name,
        audience: row.audience,
        halfDay: row.halfDay,
      })),
      published: new Set(yearRows.map((row) => row.bsYear)),
    };
  }

  private async genderFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string | undefined,
  ): Promise<string | null> {
    if (employeeId === undefined) return null;
    if (this.genderLookup === null) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'Counts for one employee are not available yet',
      });
    }
    return this.genderLookup.genderOf(tx, scope, employeeId);
  }
}
