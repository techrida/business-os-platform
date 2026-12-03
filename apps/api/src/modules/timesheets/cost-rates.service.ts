// CostRatesService: the effective-dated rate cards (D-P5-07) and the entity's workday setting (D-P5-03).
// Serves the NFRs:
// - "cost is need-to-know": every rate route needs cost_rate.read or cost_rate.write (Finance, Management, the
//   Founder); anyone else is refused before any read, so a rate never reaches an employee, a PM or a portal user;
// - "history is never rewritten": a rate row is never edited in place. A new row from F ends the person's open
//   row at F-1 in the same transaction, and "end" only sets effective_to and end_reason;
// - "no overlapping rates": every rate write runs in withTx, which takes the tenant's audit-chain lock before its
//   first statement, so two writes for one person (even one with no row yet) run one after the other and the second
//   sees what the first committed; the person's rows are also locked FOR UPDATE, as the guard's FOR SHARE read at
//   approval expects. This service is the only writer of employee_cost_rates.
// The audit events name dates only: rates are redacted from the trail by column (cost-redaction.ts) and are left out
// of the explicit before/after payloads here for the same reason.
import {
  type CostRatePersonDto,
  type EmployeeCostRateDto,
  type EmployeeCostRateInput,
  type Permission,
  type UpdateWorkdaySettingsBody,
  type WorkdaySettingsDto,
} from '@bos/contracts';
import {
  departments,
  employeeCostRates,
  idpOrgs,
  projectSettings,
  scoped,
  userEntities,
  users,
} from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, isNotNull, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import type { TxScope } from '../../platform/db/tx';
import { personLabel } from '../../platform/users/person-names';
import { selectableUser } from '../../platform/users/selectable';
import { kathmanduDay } from '../invoices/invoice-support';
import { TimesheetsCaller } from './timesheets.caller';
import {
  COST_RATE_AUDIT_ENTITY,
  DEFAULT_WORKDAY,
  PROJECT_SETTINGS_AUDIT_ENTITY,
  badRequest,
  conflict,
  forbidden,
  notFound,
  rethrowTimesheetDbError,
  staleVersion,
  toCostRateDto,
  type CostRateRow,
} from './timesheets.rules';
import { withTxRetryingDeadlock } from './timesheets.tx';

/** Injection token for a test clock; production uses the system time. */
export const TIMESHEETS_CLOCK = Symbol('TIMESHEETS_CLOCK');

/**
 * There is no project-settings permission in authz.ts. The workday converts days into hours and so into labour
 * cost, which is what cost_rate.write already governs (Finance, Management), so the update is gated on it.
 */
const WORKDAY_WRITE: Permission = 'cost_rate.write';

/** Staff holding `action` at any scope (the rate and settings permissions are all-or-nothing). */
export function assertGranted(p: Principal, action: Permission): void {
  if (p.orgKind !== 'staff' || !can(p, action).allowed) {
    throw forbidden('You may not do this');
  }
}

/** The entity's workday in hours (8.00 without a settings row), read in `q`. */
export async function workdayHoursOf(q: Pick<Db, 'select'>, scope: TxScope): Promise<string> {
  const [row] = await q
    .select({ workdayHours: projectSettings.workdayHours })
    .from(projectSettings)
    .where(scoped(scope).where(projectSettings))
    .limit(1);
  return row?.workdayHours ?? DEFAULT_WORKDAY;
}

@Injectable()
export class CostRatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: TimesheetsCaller,
    @Optional()
    @Inject(TIMESHEETS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // ------------------------------------------------------------------------------------------- rate cards

  /** Active staff of the acting entity, with only the labels the rate picker needs; hidden users flagged. */
  async listPeople(): Promise<CostRatePersonDto[]> {
    const { scope, principal } = this.caller.current();
    assertGranted(principal, 'cost_rate.read');
    const rows = await this.db
      .select({
        userId: users.id,
        displayName: users.displayName,
        jobTitle: userEntities.jobTitle,
        department: departments.name,
        selectable: sql<boolean>`${selectableUser()}`,
      })
      .from(userEntities)
      .innerJoin(
        users,
        and(eq(users.tenantId, userEntities.tenantId), eq(users.id, userEntities.userId)),
      )
      .innerJoin(idpOrgs, and(eq(idpOrgs.tenantId, users.tenantId), eq(idpOrgs.id, users.idpOrgId)))
      .leftJoin(
        departments,
        and(
          eq(departments.tenantId, userEntities.tenantId),
          eq(departments.organizationId, userEntities.organizationId),
          eq(departments.id, userEntities.departmentId),
        ),
      )
      .where(
        and(
          scoped(scope).where(userEntities),
          eq(users.status, 'active'),
          eq(idpOrgs.kind, 'staff'),
          // As in the memo directory, machine identities have no human email in the mirror.
          isNotNull(users.email),
          ne(users.email, ''),
        ),
      );
    return rows
      .map((row) => ({
        userId: row.userId,
        displayName: personLabel(row.displayName),
        role: [row.jobTitle?.trim(), row.department?.trim()].filter(Boolean).join(' · ') || null,
        ...(row.selectable ? {} : { hidden: true as const }),
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  /** One person's rate card in the acting entity, oldest first. 403 without cost_rate.read. */
  async list(userId: string): Promise<EmployeeCostRateDto[]> {
    const { scope, principal } = this.caller.current();
    assertGranted(principal, 'cost_rate.read');
    const rows = await this.db
      .select()
      .from(employeeCostRates)
      .where(scoped(scope).where(employeeCostRates, eq(employeeCostRates.userId, userId)))
      .orderBy(asc(employeeCostRates.effectiveFrom));
    return rows.map(toCostRateDto);
  }

  /**
   * A new rate row from `effectiveFrom`, open-ended. The person's open earlier row is ended the day before. 409 when
   * the window overlaps a row that already ended on or after that date, when a later row exists (a rate is added
   * at the end of the card only), or when a row already starts that day. 400 for a person who is not staff of the
   * acting entity.
   */
  async create(body: EmployeeCostRateInput, idempotencyKey: string): Promise<EmployeeCostRateDto> {
    const { scope, actor, principal } = this.caller.current();
    assertGranted(principal, 'cost_rate.write');
    try {
      return await withTxRetryingDeadlock(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          { command: 'timesheets.cost_rate.create', key: idempotencyKey, body },
          async () => ({
            status: 201,
            response: await this.createInTx(tx, scope, principal, body),
          }),
        );
        return done.response;
      });
    } catch (error) {
      rethrowTimesheetDbError(error);
    }
  }

  private async createInTx(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    body: EmployeeCostRateInput,
  ): Promise<EmployeeCostRateDto> {
    const [member] = await tx
      .select({ userId: userEntities.userId })
      .from(userEntities)
      .where(scoped(scope).where(userEntities, eq(userEntities.userId, body.userId)))
      .limit(1);
    if (member === undefined) throw badRequest('That person is not staff of this entity');

    const rows = await this.lockRateCard(tx, scope, body.userId);
    const from = body.effectiveFrom;
    if (rows.some((r) => r.effectiveFrom === from)) {
      throw conflict('This person already has a cost rate from that date');
    }
    if (rows.some((r) => r.effectiveFrom > from)) {
      throw conflict(
        'This person has a cost rate starting after that date; a new rate is added after the latest one',
      );
    }
    if (rows.some((r) => r.effectiveTo !== null && r.effectiveTo >= from)) {
      throw conflict('That date falls inside a cost rate that has already ended');
    }
    const now = this.clock();
    const open = rows.find((r) => r.effectiveTo === null);
    if (open !== undefined) {
      // F-1 in SQL: date arithmetic in JS would go through a time zone.
      await tx
        .update(employeeCostRates)
        .set({
          effectiveTo: sql`${from}::date - 1`,
          endReason: `Superseded by the rate from ${from}`,
          version: sql`${employeeCostRates.version} + 1`,
          updatedAt: now,
        })
        .where(eq(employeeCostRates.id, open.id));
      await this.audit.record(tx, {
        action: 'timesheets.cost_rate.ended',
        entityType: COST_RATE_AUDIT_ENTITY,
        entityId: open.id,
        before: { effectiveTo: null },
        after: { supersededFrom: from },
      });
    }
    const [row] = await tx
      .insert(employeeCostRates)
      .values({
        ...scope,
        userId: body.userId,
        effectiveFrom: from,
        currency: body.currency,
        hourlyRate: body.hourlyRate,
        dailyRate: body.dailyRate ?? null,
        billableHourlyRate: body.billableHourlyRate ?? null,
        billableDailyRate: body.billableDailyRate ?? null,
        note: body.note ?? null,
        createdBy: principal.userId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await this.audit.record(tx, {
      action: 'timesheets.cost_rate.created',
      entityType: COST_RATE_AUDIT_ENTITY,
      entityId: row!.id,
      after: { userId: body.userId, effectiveFrom: from, currency: body.currency },
    });
    return toCostRateDto(row!);
  }

  /**
   * Ends an open rate row today (Asia/Kathmandu), with the reason. 404 outside the entity, 409 when the row has
   * already ended, has not started yet (it would end before it starts), or expectedVersion is stale.
   */
  async end(
    id: string,
    expectedVersion: number,
    reason: string,
    idempotencyKey: string,
  ): Promise<EmployeeCostRateDto> {
    const { scope, actor, principal } = this.caller.current();
    assertGranted(principal, 'cost_rate.write');
    try {
      return await withTxRetryingDeadlock(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          {
            command: 'timesheets.cost_rate.end',
            key: idempotencyKey,
            body: { id, expectedVersion, reason },
          },
          async () => {
            const [target] = await tx
              .select({ userId: employeeCostRates.userId })
              .from(employeeCostRates)
              .where(scoped(scope).where(employeeCostRates, eq(employeeCostRates.id, id)));
            if (target === undefined) throw notFound('Cost rate');
            const row = (await this.lockRateCard(tx, scope, target.userId)).find(
              (r) => r.id === id,
            );
            if (row === undefined) throw notFound('Cost rate');
            if (row.version !== expectedVersion) throw staleVersion();
            if (row.effectiveTo !== null) throw conflict('This cost rate has already ended');
            const now = this.clock();
            const today = kathmanduDay(now);
            if (row.effectiveFrom > today) {
              throw conflict(
                'This cost rate has not started yet, so it cannot be ended today; add a corrected rate instead',
              );
            }
            const ended = await updateVersioned(tx, employeeCostRates, id, row.version, {
              effectiveTo: today,
              endReason: reason,
              updatedAt: now,
            });
            await this.audit.record(tx, {
              action: 'timesheets.cost_rate.ended',
              entityType: COST_RATE_AUDIT_ENTITY,
              entityId: id,
              before: { effectiveTo: null },
              after: { effectiveTo: today, reason },
            });
            return { status: 200, response: toCostRateDto(ended) };
          },
        );
        return done.response;
      });
    } catch (error) {
      rethrowTimesheetDbError(error);
    }
  }

  /**
   * The person's rate rows, locked FOR UPDATE. The tenant lock withTx took first already serialises every rate write,
   * a person with no row yet included, so no lock of its own is needed for the overlap checks.
   */
  private async lockRateCard(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
  ): Promise<CostRateRow[]> {
    return tx
      .select()
      .from(employeeCostRates)
      .where(scoped(scope).where(employeeCostRates, eq(employeeCostRates.userId, userId)))
      .orderBy(asc(employeeCostRates.effectiveFrom))
      .for('update');
  }

  // ------------------------------------------------------------------------------------------- workday

  /** The entity's workday (8.00 and version 0 without a row). Any staff caller who records time may read it. */
  async getWorkday(): Promise<WorkdaySettingsDto> {
    const { scope, principal } = this.caller.current();
    assertGranted(principal, 'timesheet.read');
    const [row] = await this.db
      .select()
      .from(projectSettings)
      .where(scoped(scope).where(projectSettings))
      .limit(1);
    return { workdayHours: row?.workdayHours ?? DEFAULT_WORKDAY, version: row?.version ?? 0 };
  }

  /**
   * Sets the workday (upsert). With expectedVersion, 409 unless it is the row's version. expectedVersion 0 (what GET
   * answers while the default applies) creates the row only if there is none: 409 once someone has saved it, so of
   * two admins saving from the default one wins and the other is told to reload. A create with any other
   * expectedVersion is 409 (the caller saw a row that does not exist). Entries keep the workday they were converted
   * with; the new value applies to entries created or edited from now on.
   */
  async updateWorkday(
    body: UpdateWorkdaySettingsBody,
    idempotencyKey: string,
  ): Promise<WorkdaySettingsDto> {
    const { scope, actor, principal } = this.caller.current();
    assertGranted(principal, WORKDAY_WRITE);
    return withTxRetryingDeadlock(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'timesheets.workday.update', key: idempotencyKey, body },
        async () => {
          const now = this.clock();
          // The unique (tenant, entity) key makes the insert the lock for a first write: a concurrent one waits on it.
          const inserted = await tx
            .insert(projectSettings)
            .values({ ...scope, workdayHours: body.workdayHours, createdAt: now, updatedAt: now })
            .onConflictDoNothing({
              target: [projectSettings.tenantId, projectSettings.organizationId],
            })
            .returning();
          let row = inserted[0];
          let before: string = DEFAULT_WORKDAY;
          if (row !== undefined) {
            // Throwing rolls the insert back with the rest of the transaction.
            if (body.expectedVersion !== undefined && body.expectedVersion !== 0) {
              throw staleVersion();
            }
          } else {
            const [current] = await tx
              .select()
              .from(projectSettings)
              .where(scoped(scope).where(projectSettings))
              .for('update');
            if (current === undefined) throw staleVersion();
            if (body.expectedVersion !== undefined && current.version !== body.expectedVersion) {
              throw staleVersion();
            }
            before = current.workdayHours;
            row = await updateVersioned(tx, projectSettings, current.id, current.version, {
              workdayHours: body.workdayHours,
              updatedAt: now,
            });
          }
          await this.audit.record(tx, {
            action: 'timesheets.workday.updated',
            entityType: PROJECT_SETTINGS_AUDIT_ENTITY,
            entityId: row.id,
            before: { workdayHours: before },
            after: { workdayHours: row.workdayHours },
          });
          return {
            status: 200,
            response: { workdayHours: row.workdayHours, version: row.version },
          };
        },
      );
      return done.response;
    });
  }
}
