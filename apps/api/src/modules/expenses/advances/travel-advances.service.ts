import { randomUUID } from 'node:crypto';

import {
  AdvanceLedgerEntryDtoSchema,
  AdvanceOutstandingDtoSchema,
  ExpenseApprovalFactsSchema,
  PEOPLE_ADVANCE_WRITTEN_OFF,
  TravelAdvanceApprovalSnapshotSchema,
  UpdateTravelAdvanceBodySchema,
  type AdvanceOutstandingDto,
  type AdvanceOutstandingQuery,
  type AdvanceReasonBody,
  type AdvanceWriteOffBody,
  type CreateTravelAdvanceBody,
  type ListTravelAdvancesQuery,
  type TravelAdvanceDto,
} from '@bos/contracts';
import {
  advanceLedgerEntries,
  costCenters,
  employees as employeeRows,
  expenseClaims,
  expensePaymentHandoffs,
  scoped,
  travelAdvances,
} from '@bos/db';
import { AGING_BUCKETS, Dec, agingBucket } from '@bos/money-rules';
import { Inject, Injectable, Optional, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, lt, sql } from 'drizzle-orm';

import { kathmanduDateString } from '@bos/locale';
import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { type Actor, type TxScope, withTx, READ_ONLY } from '../../../platform/db/tx';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { parseOr400 } from '../../approvals/approvals.controller';
import { ApprovalsService } from '../../approvals/requests.service';
import { TRAVEL_ADVANCE_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { LedgerService } from '../../ledger/ledger.service';
import { pgError } from '../../invoices/invoice-support';
import type { ClaimRow, PeopleVersionBody } from '../expense-claims.service';
import { ExpensesCaller } from '../expenses.caller';
import { EXPENSES_CLOCK } from '../expenses.tokens';
import type { PayoutHandoff } from '../handoffs/expense-payout.port';
import { outstandingByAdvance } from './advances.balances';
import { lockAdvance, settleIfCleared, writeLedgerEntry } from './advance-ledger';
import {
  ADVANCE_COLLECT_KINDS,
  ADVANCE_EDITABLE,
  addDaysIso,
  advanceFactsOf,
  advanceNotEditable,
  advanceNotOverdue,
  advanceNothingOutstanding,
  advanceSettlementDaysUnset,
  advanceStatusInvalid,
  advanceWriteOffDisabled,
  appliedAmount,
  daysBetweenIso,
  isOverdue,
  TRAVEL_ADVANCE_SERIES,
} from './travel-advances.rules';
import {
  badRequest,
  expensesDbError,
  forbidden,
  kathmanduMidnight,
  notFound,
  sumMoney,
} from '../expenses.rules';

export interface AdvanceBalance {
  advanceId: string;
  number: string;
  employeeId: string;
  outstandingNpr: string;
  settlementDueDate: string | null;
}

export type AdvanceRow = typeof travelAdvances.$inferSelect;
export interface AdvanceHead {
  row: AdvanceRow;
  employeeUserId: string | null;
}

function ref(scope: TxScope, head: AdvanceHead) {
  return { ...scope, ownerUserId: head.employeeUserId };
}

function conflictNoEligibleApprover() {
  return new UnprocessableEntityException({
    code: 'NO_ELIGIBLE_APPROVER',
    message:
      'This advance cannot be submitted: a stage of its approval has nobody who may decide it. Ask an administrator to check the approvers.',
  });
}

@Injectable()
export class AdvancesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ExpensesCaller,
    private readonly employees: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly settings: SettingsService,
    private readonly money: MoneyService,
    private readonly numbering: NumberingService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    @Optional() @Inject(EXPENSES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  private today(): string {
    return kathmanduDateString(this.clock());
  }

  private async writable(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
  ): Promise<AdvanceHead> {
    const head = await this.loadHead(tx, scope, id, 'update');
    if (head === null || !can(principal, 'expense.claim', ref(scope, head)).allowed)
      throw notFound('Travel advance');
    return head;
  }

  private async isManagerOf(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    employeeId: string,
  ): Promise<boolean> {
    const line = await this.reporting.lineManagerFor(tx, scope, employeeId, this.today());
    return line.userId === principal.userId;
  }

  private async mayRead(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    head: AdvanceHead,
  ): Promise<boolean> {
    if (can(principal, 'expense.read', ref(scope, head)).allowed) return true;
    return (
      can(principal, 'expense.read').allowed &&
      (await this.isManagerOf(tx, scope, principal, head.row.employeeId))
    );
  }

  private async targetEmployee(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    input: CreateTravelAdvanceBody,
  ) {
    const employee = input.employeeId
      ? await this.employees.getEmployeeRef(tx, scope, input.employeeId)
      : await this.employees.requireEmployeeForUser(tx, scope, principal.userId);
    if (!can(principal, 'expense.claim', { ...scope, ownerUserId: employee.userId }).allowed)
      throw notFound('Employee');
    return employee;
  }

  private async costCenter(tx: DbTransaction, scope: TxScope, id: string): Promise<void> {
    const [row] = await tx
      .select({ active: costCenters.active })
      .from(costCenters)
      .where(scoped(scope).where(costCenters, eq(costCenters.id, id)));
    if (row?.active !== true) throw badRequest('Choose an active cost centre.');
  }

  private async checkInput(
    tx: DbTransaction,
    scope: TxScope,
    input: Pick<CreateTravelAdvanceBody, 'tripStart' | 'tripEnd' | 'costCenterId'>,
  ): Promise<void> {
    if (input.tripEnd < input.tripStart) throw badRequest('The trip cannot end before it starts.');
    await this.costCenter(tx, scope, input.costCenterId);
  }

  private async snapshotFx(
    tx: DbTransaction,
    scope: TxScope,
    input: Pick<CreateTravelAdvanceBody, 'amount' | 'currency'>,
  ) {
    const snapshot = await this.money.toNprSnapshot(
      tx,
      scope,
      { amount: input.amount, currency: input.currency },
      kathmanduMidnight(this.today()),
    );
    return {
      fxRate: snapshot.rate,
      fxRateDate: snapshot.rateDate,
      fxRateSource: snapshot.rateSource,
      amountNpr: snapshot.amountNpr,
    };
  }

  async loadHead(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: 'update' | 'share' | null,
  ): Promise<AdvanceHead | null> {
    const where = scoped(scope).where(travelAdvances, eq(travelAdvances.id, id));
    if (lock) {
      const [locked] = await tx
        .select({ id: travelAdvances.id })
        .from(travelAdvances)
        .where(where)
        .for(lock);
      if (locked === undefined) return null;
    }
    const [head] = await tx
      .select({ row: travelAdvances, employeeUserId: employeeRows.userId })
      .from(travelAdvances)
      .innerJoin(
        employeeRows,
        and(
          eq(employeeRows.id, travelAdvances.employeeId),
          eq(employeeRows.tenantId, travelAdvances.tenantId),
          eq(employeeRows.organizationId, travelAdvances.organizationId),
        ),
      )
      .where(where);
    return head ?? null;
  }

  private async toDto(
    tx: DbTransaction,
    scope: TxScope,
    head: AdvanceHead,
  ): Promise<TravelAdvanceDto> {
    const { row } = head;
    const employee = await this.employees.getEmployeeRef(tx, scope, row.employeeId);
    const entries = await tx
      .select()
      .from(advanceLedgerEntries)
      .where(scoped(scope).where(advanceLedgerEntries, eq(advanceLedgerEntries.advanceId, row.id)))
      .orderBy(asc(advanceLedgerEntries.entryDate), asc(advanceLedgerEntries.createdAt));
    const claims = await tx
      .select({
        id: expenseClaims.id,
        number: expenseClaims.number,
        status: expenseClaims.status,
        reimbursableNpr: expenseClaims.reimbursableNpr,
      })
      .from(expenseClaims)
      .where(scoped(scope).where(expenseClaims, eq(expenseClaims.advanceId, row.id)))
      .orderBy(asc(expenseClaims.createdAt));
    const handoffs = await tx
      .selectDistinct({ kind: expensePaymentHandoffs.kind })
      .from(expensePaymentHandoffs)
      .where(
        scoped(scope).where(
          expensePaymentHandoffs,
          and(
            eq(expensePaymentHandoffs.sourceType, 'travel_advance'),
            eq(expensePaymentHandoffs.sourceId, row.id),
            inArray(expensePaymentHandoffs.status, ['open', 'picked']),
          ),
        ),
      );
    const outstandingNpr = sumMoney(entries.map((entry) => entry.amountNpr));
    const writeOffEnabled = await this.settings.get(scope, 'expense.advance.write_off_enabled');
    return {
      id: row.id,
      number: row.number,
      employeeId: row.employeeId,
      purpose: row.purpose,
      destination: row.destination,
      tripStart: row.tripStart,
      tripEnd: row.tripEnd,
      currency: row.currency.trim() as TravelAdvanceDto['currency'],
      amount: row.amount,
      fxRate: row.fxRate,
      fxRateDate: row.fxRateDate,
      fxRateSource: row.fxRateSource,
      amountNpr: row.amountNpr,
      costCenterId: row.costCenterId,
      projectId: row.projectId,
      settlementDueDate: row.settlementDueDate,
      overPolicy: row.overPolicy,
      status: row.status,
      approvalRequestId: row.approvalRequestId,
      filedBy: row.filedBy,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      disbursedAt: row.disbursedAt?.toISOString() ?? null,
      settledAt: row.settledAt?.toISOString() ?? null,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      employee: {
        id: employee.id,
        employeeNo: employee.employeeNo,
        displayName: employee.displayName,
        userId: employee.userId,
      },
      outstandingNpr,
      overdue: isOverdue(row.settlementDueDate, outstandingNpr, this.today()),
      entries: entries.map(({ tenantId: _tenantId, organizationId: _organizationId, ...entry }) =>
        AdvanceLedgerEntryDtoSchema.parse({ ...entry, createdAt: entry.createdAt.toISOString() }),
      ),
      claims,
      openHandoffKinds: handoffs
        .map((handoff) => handoff.kind)
        .sort(
          (a, b) =>
            expensePaymentHandoffs.kind.enumValues.indexOf(a) -
            expensePaymentHandoffs.kind.enumValues.indexOf(b),
        ),
      writeOffEnabled,
    };
  }

  async create(body: CreateTravelAdvanceBody): Promise<TravelAdvanceDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const employee = await this.targetEmployee(tx, scope, principal, body);
        await this.checkInput(tx, scope, body);
        const fx = await this.snapshotFx(tx, scope, body);
        const number = await this.numbering.next(tx, TRAVEL_ADVANCE_SERIES, this.clock());
        const [row] = await tx
          .insert(travelAdvances)
          .values({
            ...scope,
            number,
            employeeId: employee.id,
            purpose: body.purpose,
            destination: body.destination,
            tripStart: body.tripStart,
            tripEnd: body.tripEnd,
            currency: body.currency,
            amount: body.amount,
            ...fx,
            costCenterId: body.costCenterId,
            projectId: body.projectId ?? null,
            filedBy: principal.userId,
          })
          .returning();
        const head = await this.loadHead(tx, scope, row!.id, null);
        if (head === null) throw new Error('Created travel advance could not be reloaded.');
        return this.toDto(tx, scope, head);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async update(id: string, rawBody: unknown): Promise<TravelAdvanceDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const head = await this.writable(tx, scope, principal, id);
        const body = parseOr400(UpdateTravelAdvanceBodySchema, rawBody);
        if (!ADVANCE_EDITABLE.includes(head.row.status)) throw advanceNotEditable();
        if (
          body.advance.employeeId !== undefined &&
          body.advance.employeeId !== head.row.employeeId
        )
          throw badRequest('An advance cannot move to another person.');
        await this.checkInput(tx, scope, body.advance);
        const fx = await this.snapshotFx(tx, scope, body.advance);
        const next = await updateVersioned(tx, travelAdvances, id, body.expectedVersion, {
          purpose: body.advance.purpose,
          destination: body.advance.destination,
          tripStart: body.advance.tripStart,
          tripEnd: body.advance.tripEnd,
          currency: body.advance.currency,
          amount: body.advance.amount,
          ...fx,
          costCenterId: body.advance.costCenterId,
          projectId: body.advance.projectId ?? null,
          updatedAt: new Date(),
        });
        const nextHead = await this.loadHead(tx, scope, next.id, null);
        if (nextHead === null) throw new Error('Updated travel advance could not be reloaded.');
        return this.toDto(tx, scope, nextHead);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async submit(
    id: string,
    body: PeopleVersionBody,
    idempotencyKey: string,
  ): Promise<TravelAdvanceDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          { command: 'expenses.advance.submit', key: idempotencyKey, body: { id, ...body } },
          async () => ({
            status: 200,
            response: await this.submitInTx(tx, scope, principal, id, body),
          }),
        );
        return done.response;
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  private async submitInTx(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
    body: PeopleVersionBody,
  ): Promise<TravelAdvanceDto> {
    const head = await this.writable(tx, scope, principal, id);
    if (!ADVANCE_EDITABLE.includes(head.row.status)) throw advanceNotEditable();
    const days = await this.settings.get(scope, 'expense.advance.settlement_days');
    if (days === null) throw advanceSettlementDaysUnset();
    const fx = await this.snapshotFx(tx, scope, {
      amount: head.row.amount,
      currency: head.row.currency.trim() as CreateTravelAdvanceBody['currency'],
    });
    const today = this.today();
    const line = await this.reporting.lineManagerFor(tx, scope, head.row.employeeId, today);
    const thresholds = {
      managementNpr: await this.settings.get(scope, 'expense.band.management_npr'),
      founderNpr: await this.settings.get(scope, 'expense.band.founder_npr'),
    };
    const facts = ExpenseApprovalFactsSchema.parse(
      advanceFactsOf({
        amountNpr: fx.amountNpr,
        lineManagerUserId: line.userId,
        thresholds,
      }),
    );
    const employee = await this.employees.getEmployeeRef(tx, scope, head.row.employeeId);
    const request = await this.approvals.submit(tx, {
      documentType: TRAVEL_ADVANCE_DOCUMENT_TYPE,
      documentId: id,
      documentNumber: head.row.number,
      title: `Travel advance ${head.row.number}: ${employee.displayName}, NPR ${fx.amountNpr}`,
      snapshot: TravelAdvanceApprovalSnapshotSchema.parse({
        employeeName: employee.displayName,
        purpose: head.row.purpose,
        destination: head.row.destination,
        tripStart: head.row.tripStart,
        tripEnd: head.row.tripEnd,
        currency: head.row.currency.trim(),
        amount: head.row.amount,
        amountNpr: fx.amountNpr,
      }),
      facts,
      requesterUserId: head.employeeUserId ?? principal.userId,
      submittedByUserId: principal.userId,
      sodUserIds: [
        ...new Set(
          [head.employeeUserId, head.row.filedBy, principal.userId].filter(
            (value): value is string => value !== null,
          ),
        ),
      ],
    });
    if (request.status === 'blocked') throw conflictNoEligibleApprover();
    await updateVersioned(tx, travelAdvances, id, body.expectedVersion, {
      status: 'submitted',
      ...fx,
      settlementDueDate: addDaysIso(head.row.tripEnd, days),
      overPolicy: false,
      submittedAt: this.clock(),
      approvalRequestId: request.requestId,
      updatedAt: new Date(),
    });
    const next = await this.loadHead(tx, scope, id, null);
    if (next === null) throw new Error('Submitted travel advance could not be reloaded.');
    return this.toDto(tx, scope, next);
  }

  async cancel(id: string, body: PeopleVersionBody): Promise<TravelAdvanceDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const head = await this.writable(tx, scope, principal, id);
        if (head.row.status === 'draft' || head.row.status === 'returned') {
          await updateVersioned(tx, travelAdvances, id, body.expectedVersion, {
            status: 'cancelled',
            updatedAt: new Date(),
          });
        } else if (head.row.status === 'submitted') {
          if (head.row.approvalRequestId === null) throw advanceStatusInvalid();
          await this.approvals.cancel(
            tx,
            head.row.approvalRequestId,
            'Cancelled by the employee',
            actor,
          );
          await updateVersioned(tx, travelAdvances, id, body.expectedVersion, {
            status: 'cancelled',
            updatedAt: new Date(),
          });
        } else {
          throw advanceStatusInvalid();
        }
        const next = await this.loadHead(tx, scope, id, null);
        if (next === null) throw new Error('Cancelled travel advance could not be reloaded.');
        return this.toDto(tx, scope, next);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  private async collectOpen(
    tx: DbTransaction,
    scope: TxScope,
    advanceId: string,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: expensePaymentHandoffs.id })
      .from(expensePaymentHandoffs)
      .where(
        scoped(scope).where(
          expensePaymentHandoffs,
          and(
            eq(expensePaymentHandoffs.sourceType, 'travel_advance'),
            eq(expensePaymentHandoffs.sourceId, advanceId),
            inArray(expensePaymentHandoffs.kind, [...ADVANCE_COLLECT_KINDS]),
            inArray(expensePaymentHandoffs.status, ['open', 'picked']),
          ),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async openHandoff(
    tx: DbTransaction,
    scope: TxScope,
    row: AdvanceRow,
    kind: 'advance_disbursement' | 'advance_refund_due' | 'advance_payroll_recovery',
    amountNpr: string,
  ): Promise<void> {
    try {
      await tx.insert(expensePaymentHandoffs).values({
        ...scope,
        kind,
        sourceType: 'travel_advance',
        sourceId: row.id,
        employeeId: row.employeeId,
        direction: kind === 'advance_disbursement' ? 'pay_employee' : 'collect_from_employee',
        amountNpr,
        status: 'open',
      });
    } catch (error) {
      const pg = pgError(error);
      if (pg?.code === '23505' && pg.constraint === 'expense_payment_handoffs_live_source_unique')
        throw advanceStatusInvalid();
      throw expensesDbError(error) ?? error;
    }
  }

  async requestRefund(id: string, body: PeopleVersionBody): Promise<TravelAdvanceDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const head = await this.loadHead(tx, scope, id, 'update');
        if (head === null || !(await this.mayRead(tx, scope, principal, head)))
          throw notFound('Travel advance');
        if (
          !can(principal, 'expense.claim', ref(scope, head)).allowed &&
          !can(principal, 'expense.advance.recover').allowed
        )
          throw forbidden('You do not have permission to request a refund for this advance.');
        if (head.row.status !== 'disbursed') throw advanceStatusInvalid();
        const locked = await lockAdvance(tx, scope, id);
        if (locked === null) throw notFound('Travel advance');
        if (new Dec(locked.outstandingNpr).lte(0)) throw advanceNothingOutstanding();
        if (await this.collectOpen(tx, scope, id)) throw advanceStatusInvalid();
        await this.openHandoff(tx, scope, head.row, 'advance_refund_due', locked.outstandingNpr);
        await updateVersioned(tx, travelAdvances, id, body.expectedVersion, {
          updatedAt: new Date(),
        });
        const next = await this.loadHead(tx, scope, id, null);
        if (next === null) throw new Error('Travel advance could not be reloaded.');
        return this.toDto(tx, scope, next);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async sendToRecovery(id: string, body: AdvanceReasonBody): Promise<TravelAdvanceDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        if (!can(principal, 'expense.advance.recover').allowed)
          throw forbidden('You do not have permission to send an advance to recovery.');
        const head = await this.loadHead(tx, scope, id, 'update');
        if (head === null || !(await this.mayRead(tx, scope, principal, head)))
          throw notFound('Travel advance');
        if (head.row.status !== 'disbursed') throw advanceStatusInvalid();
        if (head.row.settlementDueDate === null || head.row.settlementDueDate >= this.today())
          throw advanceNotOverdue();
        const locked = await lockAdvance(tx, scope, id);
        if (locked === null) throw notFound('Travel advance');
        if (new Dec(locked.outstandingNpr).lte(0)) throw advanceNothingOutstanding();
        if (await this.collectOpen(tx, scope, id)) throw advanceStatusInvalid();
        await this.openHandoff(
          tx,
          scope,
          head.row,
          'advance_payroll_recovery',
          locked.outstandingNpr,
        );
        await this.audit.record(tx, {
          action: 'expense.advance.sent_to_recovery',
          entityType: 'travel_advances',
          entityId: id,
          meta: { amountNpr: locked.outstandingNpr, reason: body.reason },
        });
        await updateVersioned(tx, travelAdvances, id, body.expectedVersion, {
          updatedAt: new Date(),
        });
        const next = await this.loadHead(tx, scope, id, null);
        if (next === null) throw new Error('Travel advance could not be reloaded.');
        return this.toDto(tx, scope, next);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async writeOff(
    id: string,
    body: AdvanceWriteOffBody,
    idempotencyKey: string,
  ): Promise<TravelAdvanceDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          { command: 'expenses.advance.write_off', key: idempotencyKey, body: { id, ...body } },
          async () => ({
            status: 200,
            response: await this.writeOffInTx(tx, scope, actor, principal, id, body),
          }),
        );
        return done.response;
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  private async writeOffInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    principal: Principal,
    id: string,
    body: AdvanceWriteOffBody,
  ): Promise<TravelAdvanceDto> {
    if (!can(principal, 'expense.advance.recover').allowed)
      throw forbidden('You do not have permission to write off an advance.');
    const head = await this.loadHead(tx, scope, id, 'update');
    if (head === null || !(await this.mayRead(tx, scope, principal, head)))
      throw notFound('Travel advance');
    if (!(await this.settings.get(scope, 'expense.advance.write_off_enabled')))
      throw advanceWriteOffDisabled();
    if (head.row.status !== 'disbursed') throw advanceStatusInvalid();
    if (new Dec(body.amountNpr).lte(0)) throw badRequest('Enter an amount above zero.');
    const locked = await lockAdvance(tx, scope, id);
    if (locked === null) throw notFound('Travel advance');
    if (
      new Dec(body.amountNpr).gt(locked.outstandingNpr) ||
      new Dec(locked.outstandingNpr).isZero()
    )
      throw advanceNothingOutstanding();

    const entryId = randomUUID();
    const amount = new Dec(body.amountNpr).toFixed(2);
    await writeLedgerEntry(tx, scope, {
      id: entryId,
      advanceId: id,
      entryKind: 'written_off',
      amountNpr: `-${amount}`,
      sourceType: 'manual',
      sourceId: entryId,
      entryDate: this.today(),
      note: body.reason,
      createdBy: principal.userId,
    });
    await this.audit.record(tx, {
      action: 'expense.advance.written_off',
      entityType: 'travel_advances',
      entityId: id,
      meta: { amountNpr: amount, reason: body.reason },
    });
    await this.ledger.recordPosting(tx, scope, actor, {
      eventType: PEOPLE_ADVANCE_WRITTEN_OFF,
      sourceType: 'advance_ledger_entry',
      sourceId: entryId,
      accountingDate: this.today(),
      documentDate: this.today(),
      documentNumber: head.row.number,
      currency: 'NPR',
      fxRate: '1',
      party: { kind: 'employee', id: head.row.employeeId },
      components: [
        {
          key: 'advance_written_off',
          amount,
          amountNpr: amount,
          link: { ownerType: 'travel_advance', ownerId: id },
          dims: {
            employeeId: head.row.employeeId,
            costCenterId: head.row.costCenterId,
            ...(head.row.projectId === null ? {} : { projectId: head.row.projectId }),
          },
          memo: body.reason.slice(0, 500),
        },
      ],
    });
    const settled = await settleIfCleared(tx, scope, id, this.clock());
    await updateVersioned(tx, travelAdvances, id, body.expectedVersion + (settled ? 1 : 0), {
      updatedAt: new Date(),
    });
    const next = await this.loadHead(tx, scope, id, null);
    if (next === null) throw new Error('Written-off travel advance could not be reloaded.');
    return this.toDto(tx, scope, next);
  }

  async list(
    query: ListTravelAdvancesQuery,
  ): Promise<{ items: TravelAdvanceDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(
        this.db,
        scope,
        actor,
        async (tx) => {
          const filters = [];
          const view = query.view ?? 'mine';
          if (view === 'mine') {
            const employee = await this.employees.employeeForUser(tx, scope, principal.userId);
            if (employee === null) return { items: [], total: 0 };
            filters.push(eq(travelAdvances.employeeId, employee.id));
          } else if (view === 'team') {
            const employee = await this.employees.employeeForUser(tx, scope, principal.userId);
            if (employee === null) return { items: [], total: 0 };
            const reports = await this.reporting.directReportsOf(
              tx,
              scope,
              employee.id,
              this.today(),
            );
            if (reports.length === 0) return { items: [], total: 0 };
            filters.push(inArray(travelAdvances.employeeId, reports));
          } else {
            if (principal.grants.get('expense.read') !== 'all')
              throw forbidden('You do not have access to all travel advances.');
            if (query.employeeId !== undefined)
              filters.push(eq(travelAdvances.employeeId, query.employeeId));
          }
          if (query.status !== undefined && query.status.length > 0)
            filters.push(inArray(travelAdvances.status, [...query.status]));
          if (query.overdue === 'true') {
            filters.push(
              and(
                eq(travelAdvances.status, 'disbursed'),
                lt(travelAdvances.settlementDueDate, this.today()),
                sql`(select coalesce(sum(e.amount_npr), 0) from app.advance_ledger_entries e
                  where e.tenant_id = ${travelAdvances.tenantId}
                    and e.organization_id = ${travelAdvances.organizationId}
                    and e.advance_id = ${travelAdvances.id}) > 0`,
              ),
            );
          }
          const where = scoped(scope).where(travelAdvances, and(...filters));
          const [rows, total] = await Promise.all([
            tx
              .select()
              .from(travelAdvances)
              .where(where)
              .orderBy(desc(travelAdvances.createdAt))
              .limit(query.limit)
              .offset(query.offset),
            tx.select({ total: count() }).from(travelAdvances).where(where),
          ]);
          const items: TravelAdvanceDto[] = [];
          for (const row of rows) {
            const head = await this.loadHead(tx, scope, row.id, null);
            if (head !== null) items.push(await this.toDto(tx, scope, head));
          }
          return { items, total: total[0]?.total ?? 0 };
        },
        READ_ONLY,
      );
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async get(id: string): Promise<TravelAdvanceDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(
        this.db,
        scope,
        actor,
        async (tx) => {
          const head = await this.loadHead(tx, scope, id, null);
          if (head === null || !(await this.mayRead(tx, scope, principal, head)))
            throw notFound('Travel advance');
          return this.toDto(tx, scope, head);
        },
        READ_ONLY,
      );
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async outstandingOn(
    tx: DbTransaction,
    scope: TxScope,
    asOf: string,
    employeeId?: string,
  ): Promise<AdvanceBalance[]> {
    const balances = await outstandingByAdvance(tx, scope, {
      asOf,
      ...(employeeId === undefined ? {} : { employeeId }),
    });
    const positive = [...balances].filter(([, amount]) => new Dec(amount).gt(0));
    if (positive.length === 0) return [];
    const rows = await tx
      .select({
        id: travelAdvances.id,
        number: travelAdvances.number,
        employeeId: travelAdvances.employeeId,
        settlementDueDate: travelAdvances.settlementDueDate,
      })
      .from(travelAdvances)
      .where(
        scoped(scope).where(
          travelAdvances,
          inArray(
            travelAdvances.id,
            positive.map(([id]) => id),
          ),
        ),
      )
      .orderBy(asc(travelAdvances.number));
    return rows.map((row) => ({
      advanceId: row.id,
      number: row.number,
      employeeId: row.employeeId,
      outstandingNpr: balances.get(row.id)!,
      settlementDueDate: row.settlementDueDate,
    }));
  }

  async outstandingReport(query: AdvanceOutstandingQuery): Promise<AdvanceOutstandingDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(
        this.db,
        scope,
        actor,
        async (tx) => {
          if (principal.grants.get('expense.read') !== 'all')
            throw forbidden('You do not have access to the outstanding advance report.');
          const asOf = query.asOf ?? this.today();
          const balances = await this.outstandingOn(tx, scope, asOf);
          const rows: AdvanceOutstandingDto['rows'] = [];
          for (const balance of balances) {
            const employee = await this.employees.getEmployeeRef(tx, scope, balance.employeeId);
            const bucket =
              balance.settlementDueDate === null
                ? 'current'
                : agingBucket(balance.settlementDueDate, asOf);
            const daysOverdue =
              balance.settlementDueDate === null
                ? 0
                : Math.max(0, daysBetweenIso(balance.settlementDueDate, asOf));
            rows.push({
              advanceId: balance.advanceId,
              number: balance.number,
              employee: {
                id: employee.id,
                employeeNo: employee.employeeNo,
                displayName: employee.displayName,
                userId: employee.userId,
              },
              outstandingNpr: balance.outstandingNpr,
              settlementDueDate: balance.settlementDueDate,
              daysOverdue,
              bucket,
            });
          }
          rows.sort((a, b) => b.daysOverdue - a.daysOverdue || a.number.localeCompare(b.number));
          return AdvanceOutstandingDtoSchema.parse({
            asOf,
            totalNpr: sumMoney(rows.map((row) => row.outstandingNpr)),
            buckets: AGING_BUCKETS.map((bucket) => ({
              bucket,
              amountNpr: sumMoney(
                rows.filter((row) => row.bucket === bucket).map((row) => row.outstandingNpr),
              ),
            })),
            rows,
          });
        },
        READ_ONLY,
      );
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async recordPayrollRecovery(
    tx: DbTransaction,
    scope: TxScope,
    input: { advanceId: string; payrollInputLineId: string; amountNpr: string; entryDate: string },
  ): Promise<void> {
    const locked = await lockAdvance(tx, scope, input.advanceId);
    if (locked === null) throw notFound('Travel advance');
    const [existing] = await tx
      .select({ id: advanceLedgerEntries.id })
      .from(advanceLedgerEntries)
      .where(
        scoped(scope).where(
          advanceLedgerEntries,
          and(
            eq(advanceLedgerEntries.sourceType, 'payroll_input_line'),
            eq(advanceLedgerEntries.sourceId, input.payrollInputLineId),
            eq(advanceLedgerEntries.entryKind, 'payroll_recovered'),
          ),
        ),
      );
    if (existing !== undefined) return;
    if (locked.row.status !== 'disbursed') throw advanceStatusInvalid();
    const amount = Dec.min(new Dec(input.amountNpr), new Dec(locked.outstandingNpr));
    if (amount.lte(0)) throw advanceNothingOutstanding();
    await writeLedgerEntry(tx, scope, {
      advanceId: input.advanceId,
      entryKind: 'payroll_recovered',
      amountNpr: `-${amount.toFixed(2)}`,
      sourceType: 'payroll_input_line',
      sourceId: input.payrollInputLineId,
      entryDate: input.entryDate,
    });
    await settleIfCleared(tx, scope, input.advanceId, this.clock());
  }

  async applyHandoffDone(
    tx: DbTransaction,
    scope: TxScope,
    handoff: PayoutHandoff,
    doneAt: Date,
  ): Promise<void> {
    if (handoff.sourceType !== 'travel_advance') return;
    const locked = await lockAdvance(tx, scope, handoff.sourceId);
    if (locked === null)
      throw new Error(`advance ${handoff.sourceId} of handoff ${handoff.id} not found`);
    const entryDate = kathmanduDateString(doneAt);
    if (handoff.kind === 'advance_disbursement') {
      if (locked.row.status === 'approved') {
        await writeLedgerEntry(tx, scope, {
          advanceId: locked.row.id,
          entryKind: 'disbursed',
          amountNpr: new Dec(handoff.amountNpr).toFixed(2),
          sourceType: 'expense_payment_handoff',
          sourceId: handoff.id,
          entryDate,
        });
        await tx
          .update(travelAdvances)
          .set({
            status: 'disbursed',
            disbursedAt: doneAt,
            version: sql`${travelAdvances.version} + 1`,
            updatedAt: doneAt,
          })
          .where(scoped(scope).where(travelAdvances, eq(travelAdvances.id, locked.row.id)));
      } else if (locked.row.status !== 'disbursed' && locked.row.status !== 'settled') {
        throw advanceStatusInvalid();
      }
      return;
    }
    if (handoff.kind === 'advance_refund_due') {
      const amount = Dec.min(new Dec(handoff.amountNpr), new Dec(locked.outstandingNpr));
      if (amount.gt(0))
        await writeLedgerEntry(tx, scope, {
          advanceId: locked.row.id,
          entryKind: 'refund_received',
          amountNpr: `-${amount.toFixed(2)}`,
          sourceType: 'expense_payment_handoff',
          sourceId: handoff.id,
          entryDate,
        });
      await settleIfCleared(tx, scope, locked.row.id, doneAt);
      return;
    }
    await settleIfCleared(tx, scope, locked.row.id, doneAt);
  }

  async applyClaimAtApproval(
    tx: DbTransaction,
    scope: TxScope,
    claim: ClaimRow,
  ): Promise<ClaimRow> {
    if (claim.advanceId === null) return claim;
    const [existing] = await tx
      .select({ id: advanceLedgerEntries.id })
      .from(advanceLedgerEntries)
      .where(
        scoped(scope).where(
          advanceLedgerEntries,
          and(
            eq(advanceLedgerEntries.sourceType, 'expense_claim'),
            eq(advanceLedgerEntries.sourceId, claim.id),
            eq(advanceLedgerEntries.entryKind, 'claim_applied'),
          ),
        ),
      );
    if (existing !== undefined) {
      const [current] = await tx
        .select()
        .from(expenseClaims)
        .where(scoped(scope).where(expenseClaims, eq(expenseClaims.id, claim.id)));
      return current ?? claim;
    }
    const locked = await lockAdvance(tx, scope, claim.advanceId);
    if (locked === null || locked.row.status !== 'disbursed') return claim;
    const applied = appliedAmount(claim.reimbursableNpr, locked.outstandingNpr);
    if (applied === '0.00') return claim;
    await writeLedgerEntry(tx, scope, {
      advanceId: locked.row.id,
      entryKind: 'claim_applied',
      amountNpr: `-${applied}`,
      sourceType: 'expense_claim',
      sourceId: claim.id,
      entryDate: kathmanduDateString(this.clock()),
    });
    const [next] = await tx
      .update(expenseClaims)
      .set({
        advanceAppliedNpr: applied,
        payableNpr: new Dec(claim.reimbursableNpr).minus(applied).toFixed(2),
        updatedAt: new Date(),
      })
      .where(scoped(scope).where(expenseClaims, eq(expenseClaims.id, claim.id)))
      .returning();
    await settleIfCleared(tx, scope, locked.row.id, this.clock());
    return next ?? claim;
  }
}
