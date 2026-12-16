// The expense claim lifecycle. All record reads and writes use the caller's tenant transaction.
import {
  type CreateExpenseClaimBody,
  type ExpenseClaimDto,
  type ExpenseClaimLineDto,
  type ExpenseClaimListItemDto,
  type ExpenseClaimPreviewDto,
  type ListExpenseClaimsQuery,
  type ExpenseClaimLineInput,
  type LinkClaimAdvanceBody,
  PeopleVersionBodySchema,
  PutExpenseClaimLinesBodySchema,
  UpdateExpenseClaimBodySchema,
} from '@bos/contracts';
import {
  costCenters,
  employees,
  expenseCategories,
  expenseClaims,
  expenseClaimLines,
  expenseClaimReceipts,
  travelAdvances,
  scoped,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { ZodError, type z } from 'zod';
import { scopeWhereFor } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { type TxScope, withTx, READ_ONLY } from '../../platform/db/tx';
import {
  assertNotInfected,
  DocumentsService,
  newestNonRejected,
} from '../../platform/documents/documents.service';
import { MoneyService, shiftDay } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { kathmanduDay } from '../receivables/receivables.rules';
import { parseOr400 } from '../approvals/approvals.controller';
import { ApprovalsService } from '../approvals/requests.service';
import { requireIdempotencyKey } from '../customers/customers.types';
import { displayNameOf } from '../employees/employees.rules';
import { EmployeesService } from '../employees/employees.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { ExpenseApprovalService } from './approval/expense-approval.service';
import { EXPENSES_CLOCK } from './expenses.tokens';
import { ExpensePolicyService, type PolicyLine, type PolicyResult } from './expense-policy';
import { ExpensesCaller } from './expenses.caller';
import { ExpenseHandoffsService } from './handoffs/expense-handoffs.service';
import { advanceNotDisbursed } from './advances/travel-advances.rules';
import {
  badRequest,
  claimEmpty,
  claimNotEditable,
  claimStatusInvalid,
  EXPENSE_CANCELLABLE,
  EXPENSE_CLAIM_OWNER_TYPE,
  EXPENSE_CLAIM_SERIES,
  EXPENSE_EDITABLE,
  expensesDbError,
  forbidden,
  kathmanduMidnight,
  lineTooSmall,
  MAX_NPR,
  notFound,
  overLimit,
  receiptRequired,
  sentExpenseFields,
  sumMoney,
  totalTooLarge,
} from './expenses.rules';

export { EXPENSES_CLOCK } from './expenses.tokens';
export type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;
export type ClaimRow = typeof expenseClaims.$inferSelect;
export interface ClaimHead {
  row: ClaimRow;
  employeeUserId: string | null;
}
type LineRow = typeof expenseClaimLines.$inferSelect;

function ref(scope: TxScope, head: ClaimHead) {
  return { ...scope, ownerUserId: head.employeeUserId };
}
function editable(head: ClaimHead) {
  if (!EXPENSE_EDITABLE.includes(head.row.status)) throw claimNotEditable();
}
function totals(row: ClaimRow, lines: readonly { amountNpr: string; reimbursable: boolean }[]) {
  const totalNpr = sumMoney(lines.map((l) => l.amountNpr));
  if (new Dec(totalNpr).gt(MAX_NPR)) throw totalTooLarge();
  const reimbursableNpr = sumMoney(lines.filter((l) => l.reimbursable).map((l) => l.amountNpr));
  return {
    totalNpr,
    reimbursableNpr,
    payableNpr: new Dec(reimbursableNpr).minus(row.advanceAppliedNpr).toFixed(2),
  };
}
function policyLine(
  line: Pick<LineRow, 'expenseDate' | 'categoryId' | 'projectId' | 'amountNpr' | 'lineNo'>,
  key: string,
  projectId: string | null,
  hasReceipt: boolean,
): PolicyLine {
  return {
    key,
    lineNo: line.lineNo,
    expenseDate: line.expenseDate,
    categoryId: line.categoryId,
    projectId: line.projectId ?? projectId,
    amountNpr: line.amountNpr,
    hasReceipt,
  };
}
function listItem(row: ClaimRow, employee: ExpenseClaimDto['employee']): ExpenseClaimListItemDto {
  return {
    id: row.id,
    number: row.number,
    employee,
    purpose: row.purpose,
    totalNpr: row.totalNpr,
    payableNpr: row.payableNpr,
    status: row.status,
    overPolicy: row.overPolicy,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    version: row.version,
  };
}
function message(error: ReturnType<typeof receiptRequired>): string {
  return (error.getResponse() as { message: string }).message;
}

@Injectable()
export class ExpenseClaimsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ExpensesCaller,
    private readonly employees: EmployeesService,
    private readonly money: MoneyService,
    private readonly numbering: NumberingService,
    private readonly documents: DocumentsService,
    private readonly policy: ExpensePolicyService,
    private readonly approval: ExpenseApprovalService,
    private readonly approvals: ApprovalsService,
    private readonly reporting: ReportingLineService,
    private readonly handoffs: ExpenseHandoffsService,
    @Optional() @Inject(EXPENSES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  private async writable(tx: DbTransaction, scope: TxScope, principal: Principal, id: string) {
    const head = await this.loadHead(tx, scope, id, 'update');
    if (!head || !can(principal, 'expense.claim', ref(scope, head)).allowed)
      throw notFound('Expense claim');
    return head;
  }
  private async readable(tx: DbTransaction, scope: TxScope, principal: Principal, id: string) {
    const head = await this.loadHead(tx, scope, id, null);
    if (!head) throw notFound('Expense claim');
    if (can(principal, 'expense.read', ref(scope, head)).allowed) return head;
    const today = kathmanduDay(this.clock());
    const line = await this.reporting.lineManagerFor(tx, scope, head.row.employeeId, today);
    if (line.userId === principal.userId) return head;
    if (head.row.approvalRequestId !== null) {
      try {
        await this.approvals.get(head.row.approvalRequestId);
        return head;
      } catch (error) {
        if (!(error instanceof NotFoundException) && !(error instanceof ForbiddenException))
          throw error;
      }
    }
    throw notFound('Expense claim');
  }
  private async costCenter(tx: DbTransaction, scope: TxScope, id: string) {
    const [row] = await tx
      .select({ active: costCenters.active })
      .from(costCenters)
      .where(scoped(scope).where(costCenters, eq(costCenters.id, id)));
    if (!row?.active) throw badRequest('Choose an active cost centre.');
  }

  async loadHead(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: 'update' | 'share' | null,
  ): Promise<ClaimHead | null> {
    const where = scoped(scope).where(expenseClaims, eq(expenseClaims.id, id));
    if (lock) {
      const [locked] = await tx
        .select({ id: expenseClaims.id })
        .from(expenseClaims)
        .where(where)
        .for(lock);
      if (!locked) return null;
    }
    const [head] = await tx
      .select({ row: expenseClaims, employeeUserId: employees.userId })
      .from(expenseClaims)
      .innerJoin(
        employees,
        and(
          eq(employees.id, expenseClaims.employeeId),
          eq(employees.tenantId, expenseClaims.tenantId),
          eq(employees.organizationId, expenseClaims.organizationId),
        ),
      )
      .where(where);
    return head ?? null;
  }

  private async lines(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<ExpenseClaimLineDto[]> {
    const s = scoped(scope);
    const rows = await tx
      .select({ row: expenseClaimLines, categoryName: expenseCategories.name })
      .from(expenseClaimLines)
      .innerJoin(
        expenseCategories,
        and(
          eq(expenseCategories.id, expenseClaimLines.categoryId),
          eq(expenseCategories.tenantId, expenseClaimLines.tenantId),
          eq(expenseCategories.organizationId, expenseClaimLines.organizationId),
        ),
      )
      .where(s.where(expenseClaimLines, eq(expenseClaimLines.claimId, id)))
      .orderBy(asc(expenseClaimLines.lineNo));
    const receipts = rows.length
      ? await tx
          .select({
            lineId: expenseClaimReceipts.lineId,
            documentId: expenseClaimReceipts.documentId,
          })
          .from(expenseClaimReceipts)
          .where(
            s.where(
              expenseClaimReceipts,
              inArray(
                expenseClaimReceipts.lineId,
                rows.map((r) => r.row.id),
              ),
            ),
          )
          .orderBy(asc(expenseClaimReceipts.createdAt))
      : [];
    return rows.map(({ row, categoryName }) => {
      const { tenantId: _tenant, organizationId: _org, ...data } = row;
      return {
        ...data,
        categoryName,
        receiptDocumentIds: receipts.filter((r) => r.lineId === row.id).map((r) => r.documentId),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  async toDto(tx: DbTransaction, scope: TxScope, row: ClaimRow): Promise<ExpenseClaimDto> {
    const employee = await this.employees.getEmployeeRef(tx, scope, row.employeeId);
    const [advance] =
      row.advanceId === null
        ? []
        : await tx
            .select({ number: travelAdvances.number })
            .from(travelAdvances)
            .where(scoped(scope).where(travelAdvances, eq(travelAdvances.id, row.advanceId)));
    const handoffStatus =
      (await this.handoffs.statusForClaims(tx, scope, [row.id])).get(row.id) ?? null;
    const { tenantId: _tenant, organizationId: _org, ...data } = row;
    return {
      ...data,
      employee: {
        id: employee.id,
        employeeNo: employee.employeeNo,
        displayName: employee.displayName,
        userId: employee.userId,
      },
      lines: await this.lines(tx, scope, row.id),
      advanceNumber: advance?.number ?? null,
      handoffStatus,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      submittedAt: row.submittedAt?.toISOString() ?? null,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      paidAt: row.paidAt?.toISOString() ?? null,
    };
  }

  async create(body: CreateExpenseClaimBody): Promise<ExpenseClaimDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const employee = body.employeeId
          ? await this.employees.getEmployeeRef(tx, scope, body.employeeId)
          : await this.employees.requireEmployeeForUser(tx, scope, principal.userId);
        if (!can(principal, 'expense.claim', { ...scope, ownerUserId: employee.userId }).allowed)
          throw notFound('Employee');
        await this.costCenter(tx, scope, body.costCenterId);
        const number = await this.numbering.next(tx, EXPENSE_CLAIM_SERIES, this.clock());
        const [row] = await tx
          .insert(expenseClaims)
          .values({
            ...scope,
            number,
            employeeId: employee.id,
            purpose: body.purpose,
            costCenterId: body.costCenterId,
            projectId: body.projectId ?? null,
            filedBy: principal.userId,
          })
          .returning();
        return this.toDto(tx, scope, row!);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  private async setFlags(
    tx: DbTransaction,
    scope: TxScope,
    lines: readonly ExpenseClaimLineDto[],
    result: PolicyResult,
  ) {
    for (const line of lines)
      await tx
        .update(expenseClaimLines)
        .set({ policyFlags: result.flags.get(line.id) ?? [], updatedAt: new Date() })
        .where(scoped(scope).where(expenseClaimLines, eq(expenseClaimLines.id, line.id)));
  }

  async update(id: string, rawBody: unknown): Promise<ExpenseClaimDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const head = await this.writable(tx, scope, principal, id);
        const body = parseOr400(UpdateExpenseClaimBodySchema, rawBody);
        editable(head);
        if (body.claim.costCenterId !== undefined)
          await this.costCenter(tx, scope, body.claim.costCenterId);
        const changes = { ...sentExpenseFields(body.claim), updatedAt: new Date() };
        if (body.claim.projectId !== undefined && body.claim.projectId !== head.row.projectId) {
          const projectId = body.claim.projectId;
          const lines = await this.lines(tx, scope, id);
          const result = await this.policy.evaluate(
            tx,
            scope,
            { ...head.row, projectId },
            lines.map((l) => policyLine(l, l.id, projectId, l.receiptDocumentIds.length > 0)),
          );
          const next = await updateVersioned(tx, expenseClaims, id, body.expectedVersion, {
            ...changes,
            overPolicy: result.overPolicy,
          });
          await this.setFlags(tx, scope, lines, result);
          return this.toDto(tx, scope, next);
        }
        return this.toDto(
          tx,
          scope,
          await updateVersioned(tx, expenseClaims, id, body.expectedVersion, changes),
        );
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async linkAdvance(id: string, body: LinkClaimAdvanceBody): Promise<ExpenseClaimDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const head = await this.writable(tx, scope, principal, id);
        editable(head);
        if (body.advanceId !== null) {
          const [advance] = await tx
            .select({ id: travelAdvances.id, status: travelAdvances.status })
            .from(travelAdvances)
            .where(
              scoped(scope).where(
                travelAdvances,
                and(
                  eq(travelAdvances.id, body.advanceId),
                  eq(travelAdvances.employeeId, head.row.employeeId),
                ),
              ),
            );
          if (advance === undefined) throw notFound('Travel advance');
          if (advance.status !== 'disbursed') throw advanceNotDisbursed();
        }
        const next = await updateVersioned(tx, expenseClaims, id, body.expectedVersion, {
          advanceId: body.advanceId,
          updatedAt: new Date(),
        });
        return this.toDto(tx, scope, next);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  private async fx(
    tx: DbTransaction,
    scope: TxScope,
    line: Pick<ExpenseClaimLineInput, 'amount' | 'currency' | 'expenseDate'>,
    lineNo: number,
  ) {
    const snap = await this.money
      .toNprSnapshot(
        tx,
        scope,
        { amount: line.amount, currency: line.currency },
        kathmanduMidnight(line.expenseDate),
      )
      .catch((error: unknown) => {
        // The snapshot contract refuses an NPR amount outside numeric(18,2) before it reaches totals().
        if (
          error instanceof ZodError &&
          error.issues.length === 1 &&
          error.issues[0]?.path[0] === 'amountNpr'
        )
          throw totalTooLarge();
        throw error;
      });
    if (new Dec(snap.amountNpr).isZero()) throw lineTooSmall(lineNo);
    return {
      fxRate: snap.rate,
      fxRateDate: snap.rateDate,
      fxRateSource: snap.rateSource,
      amountNpr: snap.amountNpr,
    };
  }

  async putLines(id: string, rawBody: unknown): Promise<ExpenseClaimDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const head = await this.writable(tx, scope, principal, id);
        const body = parseOr400(PutExpenseClaimLinesBodySchema, rawBody);
        editable(head);
        const s = scoped(scope);
        const old = await this.lines(tx, scope, id);
        const keep = new Set<string>();
        const categoryIds = [...new Set(body.lines.map((l) => l.categoryId))];
        const categories = categoryIds.length
          ? await tx
              .select()
              .from(expenseCategories)
              .where(s.where(expenseCategories, inArray(expenseCategories.id, categoryIds)))
          : [];
        const docs = await this.documents.listForOwner(scope, EXPENSE_CLAIM_OWNER_TYPE, id, tx);
        const known = new Set(docs.map((d) => d.documentId));
        const converted = [];
        for (const [index, line] of body.lines.entries()) {
          const before = old.find((l) => l.id === line.id);
          if (line.id) {
            if (!before || keep.has(line.id))
              throw badRequest('A line does not belong to this claim.');
            keep.add(line.id);
          }
          const category = categories.find((c) => c.id === line.categoryId);
          if (!category || (category.status !== 'active' && before?.categoryId !== line.categoryId))
            throw badRequest('Choose an active category.');
          if (line.receiptDocumentIds.some((d) => !known.has(d)))
            throw badRequest('A receipt does not belong to this claim.');
          await assertNotInfected(tx, scope, line.receiptDocumentIds);
          const lineNo = index + 1;
          const { id: lineId, receiptDocumentIds, ...input } = line;
          converted.push({
            lineId,
            receiptDocumentIds: [...new Set(receiptDocumentIds)],
            key: lineId ?? `new-${index}`,
            data: {
              ...input,
              merchant: input.merchant ?? null,
              description: input.description ?? null,
              costCenterId: input.costCenterId ?? null,
              projectId: input.projectId ?? null,
              lineNo,
              ...(await this.fx(tx, scope, line, lineNo)),
              reimbursable: line.paymentMethod !== 'company_paid',
            },
          });
        }
        const result = await this.policy.evaluate(
          tx,
          scope,
          head.row,
          converted.map((l) =>
            policyLine(l.data, l.key, head.row.projectId, l.receiptDocumentIds.length > 0),
          ),
        );
        const next = await updateVersioned(tx, expenseClaims, id, body.expectedVersion, {
          ...totals(
            head.row,
            converted.map((l) => l.data),
          ),
          overPolicy: result.overPolicy,
          updatedAt: new Date(),
        });
        // Explicitly remove receipt links before removed lines (FK cascade also covers them).
        await tx.delete(expenseClaimReceipts).where(
          s.where(
            expenseClaimReceipts,
            inArray(
              expenseClaimReceipts.lineId,
              old.map((l) => l.id),
            ),
          ),
        );
        await tx
          .delete(expenseClaimLines)
          .where(
            s.where(
              expenseClaimLines,
              and(
                eq(expenseClaimLines.claimId, id),
                keep.size ? notInArray(expenseClaimLines.id, [...keep]) : undefined,
              ),
            ),
          );
        if (keep.size)
          await tx
            .update(expenseClaimLines)
            .set({ lineNo: sql`${expenseClaimLines.lineNo}+1000` })
            .where(s.where(expenseClaimLines, eq(expenseClaimLines.claimId, id)));
        for (const line of converted) {
          const data = {
            ...line.data,
            policyFlags: result.flags.get(line.key) ?? [],
            updatedAt: new Date(),
          };
          let lineId = line.lineId;
          if (lineId)
            await tx
              .update(expenseClaimLines)
              .set(data)
              .where(s.where(expenseClaimLines, eq(expenseClaimLines.id, lineId)));
          else {
            const [inserted] = await tx
              .insert(expenseClaimLines)
              .values({ ...scope, claimId: id, ...data })
              .returning({ id: expenseClaimLines.id });
            lineId = inserted!.id;
          }
          if (line.receiptDocumentIds.length)
            await tx
              .insert(expenseClaimReceipts)
              .values(
                line.receiptDocumentIds.map((documentId) => ({ ...scope, lineId, documentId })),
              );
        }
        return this.toDto(tx, scope, next);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  preview(id: string): Promise<ExpenseClaimPreviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const head = await this.readable(tx, scope, principal, id);
        const lines = await this.lines(tx, scope, id);
        const result = await this.policy.evaluate(
          tx,
          scope,
          head.row,
          lines.map((l) =>
            policyLine(l, l.id, head.row.projectId, l.receiptDocumentIds.length > 0),
          ),
        );
        const blockers: string[] = [];
        if (!lines.length) blockers.push(message(claimEmpty()));
        if (result.receiptMissing.length)
          blockers.push(message(receiptRequired(result.receiptMissing)));
        if (result.overLimitBlock.length) blockers.push(message(overLimit(result.overLimitBlock)));
        return {
          totalNpr: head.row.totalNpr,
          reimbursableNpr: head.row.reimbursableNpr,
          overPolicy: result.overPolicy,
          lines: lines.map((l) => ({
            lineId: l.id,
            amountNpr: l.amountNpr,
            policyFlags: result.flags.get(l.id) ?? [],
          })),
          blockers,
        };
      },
      READ_ONLY,
    );
  }

  async submit(
    id: string,
    rawBody: unknown,
    idempotencyKey: string | undefined,
  ): Promise<ExpenseClaimDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const head = await this.writable(tx, scope, principal, id);
        const key = requireIdempotencyKey(idempotencyKey);
        const body = parseOr400(PeopleVersionBodySchema, rawBody);
        const done = await withIdempotency(
          tx,
          { command: 'expenses.claim.submit', key, body: { id, ...body } },
          async () => {
            editable(head);
            const lines = await this.lines(tx, scope, id);
            if (!lines.length) throw claimEmpty();
            const docs = await this.documents.listForOwner(scope, EXPENSE_CLAIM_OWNER_TYPE, id, tx);
            await assertNotInfected(
              tx,
              scope,
              lines.flatMap((l) => l.receiptDocumentIds),
            );
            const clean = (docId: string) =>
              newestNonRejected(docs.filter((d) => d.documentId === docId))?.status === 'clean';
            const refreshed = [];
            for (const line of lines)
              refreshed.push({ ...line, ...(await this.fx(tx, scope, line, line.lineNo)) });
            const result = await this.policy.evaluate(
              tx,
              scope,
              head.row,
              refreshed.map((l) =>
                policyLine(l, l.id, head.row.projectId, l.receiptDocumentIds.some(clean)),
              ),
            );
            if (result.receiptMissing.length) throw receiptRequired(result.receiptMissing);
            if (result.overLimitBlock.length) throw overLimit(result.overLimitBlock);
            const amounts = totals(head.row, refreshed);
            for (const line of refreshed)
              await tx
                .update(expenseClaimLines)
                .set({
                  fxRate: line.fxRate,
                  fxRateDate: line.fxRateDate,
                  fxRateSource: line.fxRateSource,
                  amountNpr: line.amountNpr,
                  policyFlags: result.flags.get(line.id) ?? [],
                  updatedAt: new Date(),
                })
                .where(scoped(scope).where(expenseClaimLines, eq(expenseClaimLines.id, line.id)));
            const submittedAt = this.clock();
            const requestId = await this.approval.submitForApproval(
              tx,
              scope,
              principal,
              {
                ...head.row,
                ...amounts,
                status: 'submitted',
                submittedAt,
                overPolicy: result.overPolicy,
              },
              head.employeeUserId,
            );
            const next = await updateVersioned(tx, expenseClaims, id, body.expectedVersion, {
              ...amounts,
              status: 'submitted',
              submittedAt,
              overPolicy: result.overPolicy,
              approvalRequestId: requestId,
              updatedAt: new Date(),
            });
            return { status: 200, response: await this.toDto(tx, scope, next) };
          },
        );
        return done.response;
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async cancel(id: string, rawBody: unknown): Promise<ExpenseClaimDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const head = await this.writable(tx, scope, principal, id);
        const body = parseOr400(PeopleVersionBodySchema, rawBody);
        if (!EXPENSE_CANCELLABLE.includes(head.row.status)) throw claimStatusInvalid();
        if (head.row.status === 'submitted' && head.row.approvalRequestId !== null)
          await this.approvals.cancel(
            tx,
            head.row.approvalRequestId,
            'Cancelled by the employee',
            actor,
          );
        return this.toDto(
          tx,
          scope,
          await updateVersioned(tx, expenseClaims, id, body.expectedVersion, {
            status: 'cancelled',
            updatedAt: new Date(),
          }),
        );
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  list(
    query: ListExpenseClaimsQuery,
  ): Promise<{ items: ExpenseClaimListItemDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const view = query.view ?? 'mine';
        let baseWhere: SQL;
        let employeeId = query.employeeId;
        if (view === 'mine') {
          const me = await this.employees.employeeForUser(tx, scope, principal.userId);
          if (!me) return { items: [], total: 0 };
          employeeId = me.id;
          baseWhere = scopeWhereFor(principal, expenseClaims, 'expense.read');
        } else if (view === 'all') {
          if (principal.grants.get('expense.read') !== 'all') throw forbidden('Forbidden');
          baseWhere = scopeWhereFor(principal, expenseClaims, 'expense.read');
        } else {
          if (!principal.grants.has('expense.read')) throw forbidden('Forbidden');
          const manager = await this.employees.employeeForUser(tx, scope, principal.userId);
          if (!manager) return { items: [], total: 0 };
          const reports = await this.reporting.directReportsOf(
            tx,
            scope,
            manager.id,
            kathmanduDay(this.clock()),
          );
          if (reports.length === 0) return { items: [], total: 0 };
          baseWhere = scoped(scope).where(
            expenseClaims,
            inArray(expenseClaims.employeeId, reports),
          );
        }
        const like = query.q ? '%' + query.q.replace(/[\\%_]/g, '\\$&') + '%' : undefined;
        const where = and(
          eq(expenseClaims.tenantId, scope.tenantId),
          eq(expenseClaims.organizationId, scope.organizationId),
          baseWhere,
          employeeId ? eq(expenseClaims.employeeId, employeeId) : undefined,
          query.status?.length ? inArray(expenseClaims.status, query.status) : undefined,
          query.from ? gte(expenseClaims.createdAt, kathmanduMidnight(query.from)) : undefined,
          query.to
            ? lt(expenseClaims.createdAt, kathmanduMidnight(shiftDay(query.to, 1)))
            : undefined,
          like
            ? or(ilike(expenseClaims.number, like), ilike(expenseClaims.purpose, like))
            : undefined,
        );
        const rows = await tx
          .select({ row: expenseClaims, emp: employees })
          .from(expenseClaims)
          .innerJoin(
            employees,
            and(
              eq(employees.id, expenseClaims.employeeId),
              eq(employees.tenantId, expenseClaims.tenantId),
              eq(employees.organizationId, expenseClaims.organizationId),
            ),
          )
          .where(scoped(scope).where(expenseClaims, where))
          .orderBy(desc(expenseClaims.createdAt), desc(expenseClaims.id))
          .limit(query.limit)
          .offset(query.offset);
        const [total] = await tx
          .select({ total: count() })
          .from(expenseClaims)
          .where(scoped(scope).where(expenseClaims, where));
        return {
          items: rows.map(({ row, emp }) =>
            listItem(row, {
              id: emp.id,
              employeeNo: emp.employeeNo,
              userId: emp.userId,
              displayName: displayNameOf(emp),
            }),
          ),
          total: total?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  get(id: string): Promise<ExpenseClaimDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => this.toDto(tx, scope, (await this.readable(tx, scope, principal, id)).row),
      READ_ONLY,
    );
  }
}
