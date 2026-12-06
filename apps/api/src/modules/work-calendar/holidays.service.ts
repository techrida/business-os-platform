// Holidays of the default work calendar, entered per BS year, and the publish state of each year (P7 unit H09). A
// change to a published year adds one to its revision and runs the calendar's change listeners in the same
// transaction; a change to a draft year does neither.
import {
  DeleteHolidayQuerySchema,
  UpdateHolidayBodySchema,
  type CreateHolidayBody,
  type HolidayDto,
  type HolidayYearDto,
} from '@bos/contracts';
import { holidayYears, holidays, scoped } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';

import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { parseOr400 } from '../approvals/approvals.controller';
import { WorkCalendarCaller } from './work-calendar.caller';
import { bsLabelOf, bsYearBounds, bsYearOf } from './work-calendar.rules';
import { WorkCalendarService } from './work-calendar.service';

type HolidayRow = typeof holidays.$inferSelect;
type YearRow = typeof holidayYears.$inferSelect;

const DUPLICATE_CONSTRAINT = 'holidays_tenant_org_calendar_date_audience_unique';

function toHolidayDto(row: HolidayRow): HolidayDto {
  return {
    id: row.id,
    calendarId: row.calendarId,
    holidayDate: row.holidayDate,
    name: row.name,
    nameNp: row.nameNp,
    kind: row.kind,
    audience: row.audience,
    halfDay: row.halfDay,
    bsYear: row.bsYear,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    bs: bsLabelOf(row.holidayDate),
  };
}

/** A unique violation on the date-and-audience key becomes 409 holiday_exists; anything else passes through. */
function holidayExists(error: unknown): never {
  const pg = ((error as { cause?: unknown }).cause ?? error) as {
    code?: string;
    constraint?: string;
  };
  if (pg.code === '23505' && pg.constraint === DUPLICATE_CONSTRAINT) {
    throw new ConflictException({
      code: 'holiday_exists',
      message: 'There is already a holiday on this date for the same people',
    });
  }
  throw error;
}

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Holiday not found' });

@Injectable()
export class HolidaysService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: WorkCalendarCaller,
    private readonly calendar: WorkCalendarService,
  ) {}

  year(bsYear: number): Promise<HolidayYearDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const calendarId = await this.calendar.defaultCalendarId(tx, scope);
        const year =
          calendarId === null ? null : await this.yearRow(tx, scope, calendarId, bsYear, false);
        if (year === null)
          return { bsYear, status: 'draft', revision: 0, publishedAt: null, holidays: [] };
        return this.yearDto(tx, scope, year);
      },
      READ_ONLY,
    );
  }

  async create(body: CreateHolidayBody, idempotencyKey: string): Promise<HolidayDto> {
    const bsYear = bsYearOf(body.holidayDate);
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          {
            command: 'holiday.create',
            key: idempotencyKey,
            body: { body, organizationId: scope.organizationId },
          },
          async () => {
            const calendarId = await this.calendar.ensureDefaultCalendar(tx, scope);
            const year = await this.openYear(tx, scope, calendarId, bsYear);
            const [row] = await tx
              .insert(holidays)
              .values(
                scoped(scope).values({
                  calendarId,
                  holidayDate: body.holidayDate,
                  name: body.name,
                  nameNp: body.nameNp ?? null,
                  kind: body.kind,
                  audience: body.audience,
                  halfDay: body.halfDay,
                  bsYear,
                  createdBy: actor.id,
                }),
              )
              .returning();
            await this.afterChange(tx, scope, year, body.holidayDate, body.holidayDate);
            return { status: 201, response: toHolidayDto(row!) };
          },
        );
        return done.response;
      });
    } catch (error) {
      return holidayExists(error);
    }
  }

  /** `input` is the route's raw body: the holiday is looked up first (404), then the body is read (400). */
  async update(id: string, input: unknown): Promise<HolidayDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const row = await this.holidayRow(tx, scope, id);
        const body = parseOr400(UpdateHolidayBodySchema, input);
        const newDate = body.holiday.holidayDate ?? row.holidayDate;
        if (bsYearOf(newDate) !== row.bsYear) {
          throw new BadRequestException({
            code: 'bad_request',
            message: 'To move a holiday to another BS year, delete it and add it in that year',
          });
        }
        const year = await this.yearRow(tx, scope, row.calendarId, row.bsYear, true);
        const set: Partial<typeof holidays.$inferInsert> = { updatedAt: new Date() };
        const changes = body.holiday;
        if (changes.holidayDate !== undefined) set.holidayDate = changes.holidayDate;
        if (changes.name !== undefined) set.name = changes.name;
        if (changes.nameNp !== undefined) set.nameNp = changes.nameNp;
        if (changes.kind !== undefined) set.kind = changes.kind;
        if (changes.audience !== undefined) set.audience = changes.audience;
        if (changes.halfDay !== undefined) set.halfDay = changes.halfDay;
        const updated = await updateVersioned(tx, holidays, id, body.expectedVersion, set);
        const [from, to] = [row.holidayDate, newDate].sort();
        if (year !== null) await this.afterChange(tx, scope, year, from!, to!);
        return toHolidayDto(updated);
      });
    } catch (error) {
      return holidayExists(error);
    }
  }

  /** `query` is the route's raw query: the holiday is looked up first (404), then `expectedVersion` is read (400). */
  remove(id: string, query: unknown): Promise<void> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.holidayRow(tx, scope, id);
      const parsed = DeleteHolidayQuerySchema.safeParse(query);
      if (!parsed.success) {
        throw new BadRequestException({
          code: 'bad_request',
          message: 'expectedVersion: send the version of the holiday you read',
        });
      }
      const { expectedVersion } = parsed.data;
      const year = await this.yearRow(tx, scope, row.calendarId, row.bsYear, true);
      const deleted = await tx
        .delete(holidays)
        .where(
          scoped(scope).where(
            holidays,
            and(eq(holidays.id, id), eq(holidays.version, expectedVersion)),
          ),
        )
        .returning({ id: holidays.id });
      if (deleted.length === 0) {
        throw new ConflictException({
          code: 'conflict',
          message: 'This record was changed by someone else; reload it and try again',
        });
      }
      if (year !== null) await this.afterChange(tx, scope, year, row.holidayDate, row.holidayDate);
    });
  }

  publish(bsYear: number): Promise<HolidayYearDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const calendarId = await this.calendar.ensureDefaultCalendar(tx, scope);
      const year = await this.openYear(tx, scope, calendarId, bsYear);
      const y = holidayYears;
      const [published] = await tx
        .update(y)
        .set({
          status: 'published',
          revision: sql`${y.revision} + 1`,
          publishedBy: actor.id,
          publishedAt: sql`now()`,
          version: sql`${y.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(y.id, year.id))
        .returning();
      const { start, end } = bsYearBounds(bsYear);
      await this.calendar.notifyChange(tx, scope, { kind: 'holiday', from: start, to: end });
      return this.yearDto(tx, scope, published!);
    });
  }

  // ------------------------------------------------------------------ private

  private async holidayRow(tx: DbTransaction, scope: TxScope, id: string): Promise<HolidayRow> {
    const [row] = await tx
      .select()
      .from(holidays)
      .where(scoped(scope).where(holidays, eq(holidays.id, id)));
    if (row === undefined) throw notFound();
    return row;
  }

  private async yearRow(
    tx: DbTransaction,
    scope: TxScope,
    calendarId: string,
    bsYear: number,
    lock: boolean,
  ): Promise<YearRow | null> {
    const y = holidayYears;
    const query = tx
      .select()
      .from(y)
      .where(scoped(scope).where(y, and(eq(y.calendarId, calendarId), eq(y.bsYear, bsYear))));
    const [row] = lock ? await query.for('update') : await query;
    return row ?? null;
  }

  /** The year row of the calendar, created as a draft at revision 0 when missing, and locked. */
  private async openYear(
    tx: DbTransaction,
    scope: TxScope,
    calendarId: string,
    bsYear: number,
  ): Promise<YearRow> {
    const y = holidayYears;
    await tx
      .insert(y)
      .values(scoped(scope).values({ calendarId, bsYear }))
      .onConflictDoNothing({ target: [y.tenantId, y.organizationId, y.calendarId, y.bsYear] });
    const year = await this.yearRow(tx, scope, calendarId, bsYear, true);
    if (year === null) throw new Error(`holiday year ${bsYear} vanished after it was opened`);
    return year;
  }

  /** A published year moves one revision and tells the listeners the changed days; a draft year does neither. */
  private async afterChange(
    tx: DbTransaction,
    scope: TxScope,
    year: YearRow,
    from: string,
    to: string,
  ): Promise<void> {
    if (year.status !== 'published') return;
    const y = holidayYears;
    await tx
      .update(y)
      .set({
        revision: sql`${y.revision} + 1`,
        version: sql`${y.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(y.id, year.id));
    await this.calendar.notifyChange(tx, scope, { kind: 'holiday', from, to });
  }

  private async yearDto(tx: DbTransaction, scope: TxScope, year: YearRow): Promise<HolidayYearDto> {
    const h = holidays;
    const rows = await tx
      .select()
      .from(h)
      .where(
        scoped(scope).where(h, and(eq(h.calendarId, year.calendarId), eq(h.bsYear, year.bsYear))),
      )
      .orderBy(asc(h.holidayDate), asc(h.audience));
    return {
      bsYear: year.bsYear,
      status: year.status,
      revision: year.revision,
      publishedAt: year.publishedAt?.toISOString() ?? null,
      holidays: rows.map(toHolidayDto),
    };
  }
}
