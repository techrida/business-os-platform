// RecurrenceService (P7 C21): the recurrence of a recurring sales order. `put` sets the periods of a DRAFT order;
// `renew` adds the next term to a confirmed order and `end` cancels its remaining planned periods, both through the
// amendment helpers (recurrence-amendment.ts). `get` and `dtoOf` read the recurrence and the order's dated lines.
// Every route is idempotent. The order is looked up in the acting entity first: another entity's order is a 404
// whatever the body says. Money is Dec. Never import sales-orders.service.ts here: it imports this file.
import {
  EndRecurrenceBodySchema,
  RecurrenceInputSchema,
  RenewRecurrenceBodySchema,
  type RecurrenceDto,
} from '@bos/contracts';
import {
  billingScheduleLines,
  quotations,
  salesOrderRecurrences,
  salesOrders,
  scoped,
} from '@bos/db';
import { addDaysToDay, addMonthsToDay } from '@bos/locale';
import { Dec } from '@bos/money-rules';
import { ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';

import { scopeWhereFor } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import { canOnOrder } from '../order-reach';
import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { parseOr400 } from '../../approvals/approvals.controller';
import { LedgerService } from '../../ledger/ledger.service';
import { SalesOrdersCaller } from '../sales-orders.caller';
import { appendRecurrenceTerm, cancelRecurrenceLines } from './recurrence-amendment';
import {
  generatePeriodLines,
  periodLabel,
  PERIOD_MONTHS,
  renewalDueOn,
  splitLastTakesRest,
} from './recurrence-lines';
import {
  ended,
  noRecurrence,
  notDraft,
  notFound,
  notRecurring,
  RECURRENCE_CLOCK,
  renewalNotAllowed,
  staleRecurrence,
  totalMismatch,
} from './recurrence.errors';

const AUDIT_ENTITY = 'sales_order_recurrences';

type RecurrenceRow = typeof salesOrderRecurrences.$inferSelect;
type OrderRow = typeof salesOrders.$inferSelect;

/** The recurrence row as the box that made its lines (for generatePeriodLines). */
const asInput = (rec: RecurrenceRow) => ({
  frequency: rec.frequency,
  calendar: rec.calendar,
  billTiming: rec.billTiming,
  periodAmount: rec.periodAmount,
  termPeriods: rec.termPeriods,
  firstPeriodStart: rec.firstPeriodStart,
  renewalMode: rec.renewalMode,
  renewalNoticeDays: rec.renewalNoticeDays,
});

@Injectable()
export class RecurrenceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: SalesOrdersCaller,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    @Optional() @Inject(NotifyService) private readonly notify?: NotifyService,
    @Optional()
    @Inject(RECURRENCE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** 200 with the recurrence set on a DRAFT recurring order; its dated lines are replaced. */
  put(orderId: string, rawBody: unknown, idempotencyKey: string): Promise<RecurrenceDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.authorizeOrder(tx, scope, orderId, principal, true);
      const body = parseOr400(RecurrenceInputSchema, rawBody);
      const done = await withIdempotency(
        tx,
        { command: 'sales_order.recurrence.put', key: idempotencyKey, body: { orderId, body } },
        async () => ({ status: 200, response: await this.putInTx(tx, scope, orderId, body) }),
      );
      return done.response;
    });
  }

  private async putInTx(
    tx: DbTransaction,
    scope: TxScope,
    orderId: string,
    body: ReturnType<typeof RecurrenceInputSchema.parse>,
  ): Promise<RecurrenceDto> {
    const order = await this.lockedOrder(tx, scope, orderId);
    if (order.status !== 'draft') throw notDraft();
    if (order.billingMode !== 'recurring') throw notRecurring();
    const expected = new Dec(body.periodAmount).times(body.termPeriods);
    if (!expected.eq(order.taxableAmount)) {
      throw totalMismatch(expected.toFixed(2), order.taxableAmount);
    }
    const periods = generatePeriodLines(body);
    const amounts = splitLastTakesRest(order.total, periods.length);
    const nprs = splitLastTakesRest(order.amountNpr, periods.length);
    const own = {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      salesOrderId: orderId,
    };
    await tx
      .delete(billingScheduleLines)
      .where(
        scoped(scope).where(billingScheduleLines, eq(billingScheduleLines.salesOrderId, orderId)),
      );
    await tx.insert(billingScheduleLines).values(
      periods.map((p, i) => ({
        ...own,
        seq: p.seq,
        label: p.label,
        trigger: 'date' as const,
        percent: null,
        amount: amounts[i]!,
        amountNpr: nprs[i]!,
        plannedDate: p.plannedDate,
        status: 'planned' as const,
      })),
    );
    const fields = {
      frequency: body.frequency,
      calendar: body.calendar,
      billTiming: body.billTiming,
      periodAmount: body.periodAmount,
      termPeriods: body.termPeriods,
      firstPeriodStart: body.firstPeriodStart,
      renewalMode: body.renewalMode,
      renewalNoticeDays: body.renewalNoticeDays,
    };
    const [existing] = await tx
      .select()
      .from(salesOrderRecurrences)
      .where(
        scoped(scope).where(salesOrderRecurrences, eq(salesOrderRecurrences.salesOrderId, orderId)),
      )
      .for('update');
    let recurrenceId: string;
    if (existing === undefined) {
      const [created] = await tx
        .insert(salesOrderRecurrences)
        .values({ ...own, ...fields, status: 'active' })
        .returning({ id: salesOrderRecurrences.id });
      recurrenceId = created!.id;
    } else {
      await updateVersioned(tx, salesOrderRecurrences, existing.id, existing.version, {
        ...fields,
        status: 'active',
        renewalNotifiedAt: null,
        updatedAt: this.clock(),
      });
      recurrenceId = existing.id;
    }
    await this.audit.record(tx, {
      action: 'sales_order.recurrence_set',
      entityType: AUDIT_ENTITY,
      entityId: recurrenceId,
      before: null,
      after: body,
    });
    return (await this.dtoOf(tx, scope, orderId))!;
  }

  /** 200 with the recurrence of the order. 404 outside the entity and for an order with none. */
  get(orderId: string): Promise<RecurrenceDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.authorizeOrder(tx, scope, orderId, principal, false);
        const dto = await this.dtoOf(tx, scope, orderId);
        if (dto === null) throw noRecurrence();
        return dto;
      },
      READ_ONLY,
    );
  }

  /** Adds the next term of `termPeriods` periods to a confirmed order. */
  renew(orderId: string, rawBody: unknown, idempotencyKey: string): Promise<RecurrenceDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.authorizeOrder(tx, scope, orderId, principal, true);
      const body = parseOr400(RenewRecurrenceBodySchema, rawBody);
      const done = await withIdempotency(
        tx,
        { command: 'sales_order.recurrence.renew', key: idempotencyKey, body: { orderId, body } },
        async () => {
          const rec = await this.lockedRecurrence(tx, scope, orderId);
          if (rec.status === 'ended') throw ended();
          if (rec.renewalMode === 'none') throw renewalNotAllowed();
          if (rec.version !== body.expectedVersion) throw staleRecurrence();
          const nextStart = addMonthsToDay(
            rec.firstPeriodStart,
            rec.termPeriods * PERIOD_MONTHS[rec.frequency],
            rec.calendar,
          );
          const next = generatePeriodLines({
            ...asInput(rec),
            firstPeriodStart: nextStart,
            termPeriods: body.termPeriods,
          });
          const done = await this.datedLineCount(tx, scope, orderId);
          const periods = next.map((p, i) => ({
            label: periodLabel(done + i + 1, p.periodStart, p.periodEnd, rec.calendar),
            plannedDate: p.plannedDate,
          }));
          await appendRecurrenceTerm(this.deps(), tx, scope, {
            salesOrderId: orderId,
            periodAmount: rec.periodAmount,
            periods,
          });
          await updateVersioned(tx, salesOrderRecurrences, rec.id, body.expectedVersion, {
            firstPeriodStart: nextStart,
            termPeriods: body.termPeriods,
            renewalNotifiedAt: null,
            updatedAt: this.clock(),
          });
          await this.audit.record(tx, {
            action: 'sales_order.recurrence_renewed',
            entityType: AUDIT_ENTITY,
            entityId: rec.id,
            before: null,
            after: null,
            meta: {
              fromTermStart: rec.firstPeriodStart,
              toTermStart: nextStart,
              termPeriods: body.termPeriods,
            },
          });
          return { status: 200, response: (await this.dtoOf(tx, scope, orderId))! };
        },
      );
      return done.response;
    });
  }

  /** Ends the recurrence: its remaining planned periods are cancelled, billed ones stay. */
  end(orderId: string, rawBody: unknown, idempotencyKey: string): Promise<RecurrenceDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.authorizeOrder(tx, scope, orderId, principal, true);
      const body = parseOr400(EndRecurrenceBodySchema, rawBody);
      const done = await withIdempotency(
        tx,
        { command: 'sales_order.recurrence.end', key: idempotencyKey, body: { orderId, body } },
        async () => {
          const rec = await this.lockedRecurrence(tx, scope, orderId);
          if (rec.status === 'ended') throw ended();
          if (rec.version !== body.expectedVersion) throw staleRecurrence();
          const { cancelledSeqs } = await cancelRecurrenceLines(this.deps(), tx, scope, {
            salesOrderId: orderId,
          });
          const now = this.clock();
          await updateVersioned(tx, salesOrderRecurrences, rec.id, body.expectedVersion, {
            status: 'ended',
            endedAt: now,
            endReason: body.reason,
            updatedAt: now,
          });
          await this.audit.record(tx, {
            action: 'sales_order.recurrence_ended',
            entityType: AUDIT_ENTITY,
            entityId: rec.id,
            before: null,
            after: null,
            meta: { reason: body.reason, cancelledSeqs },
          });
          return { status: 200, response: (await this.dtoOf(tx, scope, orderId))! };
        },
      );
      return done.response;
    });
  }

  /** For loadDetail: the DTO of the order's recurrence, or null. */
  async dtoOf(tx: DbTransaction, scope: TxScope, orderId: string): Promise<RecurrenceDto | null> {
    const [rec] = await tx
      .select()
      .from(salesOrderRecurrences)
      .where(
        scoped(scope).where(salesOrderRecurrences, eq(salesOrderRecurrences.salesOrderId, orderId)),
      );
    if (rec === undefined) return null;
    const lines = await tx
      .select({
        id: billingScheduleLines.id,
        seq: billingScheduleLines.seq,
        plannedDate: billingScheduleLines.plannedDate,
        amount: billingScheduleLines.amount,
        status: billingScheduleLines.status,
      })
      .from(billingScheduleLines)
      .where(
        scoped(scope).where(
          billingScheduleLines,
          and(
            eq(billingScheduleLines.salesOrderId, orderId),
            eq(billingScheduleLines.trigger, 'date'),
          ),
        ),
      )
      .orderBy(asc(billingScheduleLines.seq));
    const step = PERIOD_MONTHS[rec.frequency];
    const periods: RecurrenceDto['periods'] = [];
    for (const line of lines) {
      if (line.plannedDate === null) continue;
      // The period runs from the planned day (in advance) or from one period before it (in arrears).
      const periodStart =
        rec.billTiming === 'advance'
          ? line.plannedDate
          : addMonthsToDay(line.plannedDate, -step, rec.calendar);
      const periodEnd = addDaysToDay(addMonthsToDay(periodStart, step, rec.calendar), -1);
      periods.push({
        scheduleLineId: line.id,
        seq: line.seq,
        periodStart,
        periodEnd,
        plannedDate: line.plannedDate,
        amount: line.amount,
        status: line.status,
      });
    }
    return {
      id: rec.id,
      frequency: rec.frequency,
      calendar: rec.calendar,
      billTiming: rec.billTiming,
      periodAmount: rec.periodAmount,
      termPeriods: rec.termPeriods,
      firstPeriodStart: rec.firstPeriodStart,
      renewalMode: rec.renewalMode,
      renewalNoticeDays: rec.renewalNoticeDays,
      status: rec.status,
      endedAt: rec.endedAt === null ? null : rec.endedAt.toISOString(),
      endReason: rec.endReason,
      renewalDueOn: rec.status === 'ended' ? null : renewalDueOn(rec),
      periods,
      version: rec.version,
    };
  }

  private deps() {
    return { ledger: this.ledger, audit: this.audit, notify: this.notify, clock: this.clock };
  }

  private async authorizeOrder(
    tx: DbTransaction,
    scope: TxScope,
    orderId: string,
    principal: Principal,
    write: boolean,
  ): Promise<void> {
    const [owners] = await tx
      .select({
        tenantId: salesOrders.tenantId,
        organizationId: salesOrders.organizationId,
        createdBy: salesOrders.createdBy,
        quotationOwnerUserId: quotations.ownerUserId,
      })
      .from(salesOrders)
      .leftJoin(
        quotations,
        scoped(scope).where(quotations, eq(quotations.id, salesOrders.quotationId)),
      )
      .where(
        scoped(scope).where(
          salesOrders,
          and(
            eq(salesOrders.id, orderId),
            scopeWhereFor(principal, salesOrders, 'sales_order.read'),
          ),
        ),
      );
    if (owners === undefined || principal.orgKind !== 'staff') throw notFound();
    if (write) {
      const decision = canOnOrder(principal, 'sales_order.confirm', owners);
      if (!decision.allowed) {
        throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden' });
      }
    }
  }

  private async lockedOrder(tx: DbTransaction, scope: TxScope, orderId: string): Promise<OrderRow> {
    const [order] = await tx
      .select()
      .from(salesOrders)
      .where(scoped(scope).where(salesOrders, eq(salesOrders.id, orderId)))
      .for('update');
    if (order === undefined) throw notFound();
    return order;
  }

  private async lockedRecurrence(
    tx: DbTransaction,
    scope: TxScope,
    orderId: string,
  ): Promise<RecurrenceRow> {
    const [rec] = await tx
      .select()
      .from(salesOrderRecurrences)
      .where(
        scoped(scope).where(salesOrderRecurrences, eq(salesOrderRecurrences.salesOrderId, orderId)),
      )
      .for('update');
    if (rec === undefined) throw notRecurring();
    return rec;
  }

  private async datedLineCount(
    tx: DbTransaction,
    scope: TxScope,
    orderId: string,
  ): Promise<number> {
    const rows = await tx
      .select({ id: billingScheduleLines.id })
      .from(billingScheduleLines)
      .where(
        scoped(scope).where(
          billingScheduleLines,
          and(
            eq(billingScheduleLines.salesOrderId, orderId),
            eq(billingScheduleLines.trigger, 'date'),
          ),
        ),
      );
    return rows.length;
  }
}
