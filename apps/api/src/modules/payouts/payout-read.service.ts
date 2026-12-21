// Read side of payouts (P7 unit F11): the DTOs commands and reads return, and the per-bill view the bill page and
// F13 use. Every row it hands out has passed redactPayout.
import type { Currency, PayoutDetailDto, PayoutDto, PayoutLineDto } from '@bos/contracts';
import {
  cashAccounts,
  companyBankAccounts,
  openItems,
  parties,
  paymentRequests,
  payoutBatches,
  payoutLines,
  payoutProofs,
  payouts,
  scoped,
  users,
  vendorBills,
  type PayoutPayeeKind,
  type PayoutRow,
} from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { PayoutPayeeDescriber } from './payouts.service';
import { redactPayout } from './payout-redaction';
import { requestOutstanding } from './payout.rules';

export interface BillPayoutView {
  payoutId: string;
  number: string;
  paidOn: string;
  currency: Currency;
  amount: string;
  bankReference: string | null;
  taxWithheld: string;
}

const iso = (at: Date) => at.toISOString();
const isoOrNull = (at: Date | null) => (at === null ? null : at.toISOString());

@Injectable()
export class PayoutReadService {
  private readonly describers = new Map<PayoutPayeeKind, PayoutPayeeDescriber>();

  constructor(@Inject(DB) private readonly db: Db) {}

  registerDescriber(kind: PayoutPayeeKind, describer: PayoutPayeeDescriber): void {
    if (this.describers.has(kind)) throw new Error(`payout describer ${kind} registered twice`);
    this.describers.set(kind, describer);
  }

  /** The bill's confirmed payouts, each with the bill's share of it. A bill of another entity gives []. */
  async listForBill(scope: TxScope, vendorBillId: string): Promise<BillPayoutView[]> {
    return withTx(
      this.db,
      scope,
      systemActor('payout-read'),
      async (tx) => {
        const [item] = await tx
          .select({ id: openItems.id })
          .from(openItems)
          .where(
            scoped(scope).where(
              openItems,
              and(
                eq(openItems.side, 'payable'),
                eq(openItems.direction, 'credit'),
                eq(openItems.sourceType, 'vendor_bill'),
                eq(openItems.sourceId, vendorBillId),
              ),
            ),
          )
          .limit(1);
        if (item === undefined) return [];
        const rows = await tx
          .select({
            payoutId: payouts.id,
            payeeKind: payouts.payeeKind,
            number: payouts.number,
            paidOn: payouts.paidOn,
            currency: payouts.currency,
            bankReference: payouts.bankReference,
            amount: sql<string>`sum(${payoutLines.amount})::numeric(18,2)::text`,
          })
          .from(payouts)
          .innerJoin(
            payoutLines,
            and(
              eq(payoutLines.tenantId, payouts.tenantId),
              eq(payoutLines.organizationId, payouts.organizationId),
              eq(payoutLines.payoutId, payouts.id),
            ),
          )
          .where(
            and(
              scoped(scope).where(payouts, eq(payouts.status, 'confirmed')),
              eq(payoutLines.openItemId, item.id),
            ),
          )
          .groupBy(payouts.id)
          .orderBy(asc(payouts.paidOn), asc(payouts.number));
        return rows
          .map((r) => redactPayout(undefined, r, ['payment_request_line']))
          .filter((r): r is (typeof rows)[number] => r !== null)
          .map((r) => ({
            payoutId: r.payoutId,
            number: r.number ?? '',
            paidOn: r.paidOn,
            currency: r.currency,
            amount: r.amount,
            bankReference: r.bankReference,
            taxWithheld: '0.00',
          }));
      },
      READ_ONLY,
    );
  }

  async toDto(tx: DbTransaction, scope: TxScope, rows: readonly PayoutRow[]): Promise<PayoutDto[]> {
    if (rows.length === 0) return [];
    const distinct = (values: (string | null)[]) => [
      ...new Set(values.filter((v): v is string => v !== null)),
    ];
    const vendorIds = distinct(rows.map((r) => r.vendorId));
    const accountIds = distinct(rows.map((r) => r.fromBankAccountId));
    const cashAccountIds = distinct(rows.map((r) => r.fromCashAccountId));
    const userIds = distinct(rows.flatMap((r) => [r.recordedBy, r.confirmedBy]));
    const requestIds = distinct(rows.map((r) => r.paymentRequestId));
    const batchIds = distinct(rows.map((r) => r.batchId));

    const vendorNames = new Map(
      vendorIds.length === 0
        ? []
        : (
            await tx
              .select({ id: parties.id, name: parties.legalName })
              .from(parties)
              .where(and(eq(parties.tenantId, scope.tenantId), inArray(parties.id, vendorIds)))
          ).map((v) => [v.id, v.name]),
    );
    const accountNames = new Map(
      accountIds.length === 0
        ? []
        : (
            await tx
              .select({ id: companyBankAccounts.id, name: companyBankAccounts.name })
              .from(companyBankAccounts)
              .where(
                scoped(scope).where(
                  companyBankAccounts,
                  inArray(companyBankAccounts.id, accountIds),
                ),
              )
          ).map((a) => [a.id, a.name]),
    );
    const cashAccountNames = new Map(
      cashAccountIds.length === 0
        ? []
        : (
            await tx
              .select({ id: cashAccounts.id, name: cashAccounts.name })
              .from(cashAccounts)
              .where(scoped(scope).where(cashAccounts, inArray(cashAccounts.id, cashAccountIds)))
          ).map((a) => [a.id, a.name]),
    );
    const userNames = new Map(
      userIds.length === 0
        ? []
        : (
            await tx
              .select({ id: users.id, displayName: users.displayName, email: users.email })
              .from(users)
              .where(and(eq(users.tenantId, scope.tenantId), inArray(users.id, userIds)))
          ).map((u) => [u.id, u.displayName ?? u.email]),
    );
    const requestNumbers = new Map(
      requestIds.length === 0
        ? []
        : (
            await tx
              .select({ id: paymentRequests.id, number: paymentRequests.number })
              .from(paymentRequests)
              .where(scoped(scope).where(paymentRequests, inArray(paymentRequests.id, requestIds)))
          ).map((r) => [r.id, r.number]),
    );
    const batchNumbers = new Map(
      batchIds.length === 0
        ? []
        : (
            await tx
              .select({ id: payoutBatches.id, number: payoutBatches.number })
              .from(payoutBatches)
              .where(scoped(scope).where(payoutBatches, inArray(payoutBatches.id, batchIds)))
          ).map((b) => [b.id, b.number]),
    );
    const payeeNames = new Map<string, string>();
    const payeeKinds = new Set(rows.map((r) => r.payeeKind).filter((kind) => kind !== 'vendor'));
    for (const kind of payeeKinds) {
      const describer = this.describers.get(kind);
      if (describer === undefined) continue;
      const names = await describer.payeeNames(
        tx,
        scope,
        rows.filter((r) => r.payeeKind === kind),
      );
      for (const [payoutId, name] of names) payeeNames.set(payoutId, name);
    }

    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      seq: r.seq,
      fiscalYear: r.fiscalYear,
      payeeKind: r.payeeKind,
      vendorId: r.vendorId,
      employeeId: r.employeeId,
      payrollRunId: r.payrollRunId,
      direction: r.direction,
      paymentRequestId: r.paymentRequestId,
      method: r.method,
      fromBankAccountId: r.fromBankAccountId,
      fromCashAccountId: r.fromCashAccountId,
      payeeBankLast4: r.payeeBankLast4,
      currency: r.currency,
      amount: r.amount,
      paidOn: r.paidOn,
      bankReference: r.bankReference,
      chequeId: r.chequeId,
      status: r.status,
      recordedBy: r.recordedBy,
      confirmedBy: r.confirmedBy,
      confirmedAt: isoOrNull(r.confirmedAt),
      soleEligibleReason: r.soleEligibleReason,
      rejectionReason: r.rejectionReason,
      reversalReason: r.reversalReason,
      reversedBy: r.reversedBy,
      reversedAt: isoOrNull(r.reversedAt),
      fxRate: r.fxRate,
      fxSource: r.fxSource,
      fxDate: r.fxDate,
      amountNpr: r.amountNpr,
      version: r.version,
      createdAt: iso(r.createdAt),
      updatedAt: iso(r.updatedAt),
      payeeName:
        r.payeeKind === 'vendor'
          ? r.vendorId === null
            ? null
            : (vendorNames.get(r.vendorId) ?? null)
          : (payeeNames.get(r.id) ?? null),
      fromAccountName:
        r.fromBankAccountId !== null
          ? (accountNames.get(r.fromBankAccountId) ?? 'Unknown account')
          : r.fromCashAccountId !== null
            ? (cashAccountNames.get(r.fromCashAccountId) ?? 'Unknown account')
            : 'Unknown account',
      recordedByName: userNames.get(r.recordedBy) ?? 'Unknown user',
      confirmedByName: r.confirmedBy === null ? null : (userNames.get(r.confirmedBy) ?? null),
      paymentRequestNumber:
        r.paymentRequestId === null ? null : (requestNumbers.get(r.paymentRequestId) ?? null),
      batchId: r.batchId,
      batchNumber: r.batchId === null ? null : (batchNumbers.get(r.batchId) ?? null),
    }));
  }

  async detail(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<PayoutDetailDto | undefined> {
    const [row] = await tx
      .select()
      .from(payouts)
      .where(scoped(scope).where(payouts, eq(payouts.id, id)));
    if (row === undefined) return undefined;
    const [dto] = await this.toDto(tx, scope, [row]);
    if (dto === undefined) return undefined;

    const lineRows = await tx
      .select({
        line: payoutLines,
        billNumber: vendorBills.number,
        vendorInvoiceNo: vendorBills.vendorInvoiceNo,
      })
      .from(payoutLines)
      .leftJoin(
        openItems,
        and(
          eq(openItems.tenantId, payoutLines.tenantId),
          eq(openItems.organizationId, payoutLines.organizationId),
          eq(openItems.id, payoutLines.openItemId),
        ),
      )
      .leftJoin(
        vendorBills,
        and(
          eq(vendorBills.tenantId, openItems.tenantId),
          eq(vendorBills.organizationId, openItems.organizationId),
          eq(openItems.sourceType, 'vendor_bill'),
          eq(vendorBills.id, openItems.sourceId),
        ),
      )
      .where(scoped(scope).where(payoutLines, eq(payoutLines.payoutId, row.id)))
      .orderBy(asc(payoutLines.lineNo));
    const lineLabels =
      row.payeeKind === 'vendor'
        ? new Map<string, string>()
        : ((await this.describers.get(row.payeeKind)?.lineLabels(
            tx,
            scope,
            lineRows.map(({ line }) => line),
          )) ?? new Map<string, string>());
    const lines: PayoutLineDto[] = lineRows.map(({ line, billNumber, vendorInvoiceNo }) => ({
      id: line.id,
      payoutId: line.payoutId,
      lineNo: line.lineNo,
      sourceKind: line.sourceKind,
      paymentRequestLineId: line.paymentRequestLineId,
      openItemId: line.openItemId,
      handoffId: line.handoffId,
      taxPaymentId: line.taxPaymentId ?? null,
      payslipId: line.payslipId ?? null,
      amount: line.amount,
      createdAt: iso(line.createdAt),
      label:
        row.payeeKind === 'vendor'
          ? line.sourceKind === 'advance'
            ? 'Advance'
            : (billNumber ?? vendorInvoiceNo ?? 'Bill')
          : (lineLabels.get(line.id) ?? 'Item'),
    }));

    const proofs = await tx
      .select({ id: payoutProofs.documentId })
      .from(payoutProofs)
      .where(scoped(scope).where(payoutProofs, eq(payoutProofs.payoutId, row.id)))
      .orderBy(asc(payoutProofs.createdAt), asc(payoutProofs.id));

    let outstanding: string | null = null;
    if (row.paymentRequestId !== null) {
      const [request] = await tx
        .select({
          totalAmount: paymentRequests.totalAmount,
          closedShortAmount: paymentRequests.closedShortAmount,
          confirmedPaid: sql<string>`coalesce((
            SELECT sum(p.amount) FROM app.payouts p
            WHERE p.tenant_id = app.payment_requests.tenant_id
              AND p.organization_id = app.payment_requests.organization_id
              AND p.payment_request_id = app.payment_requests.id
              AND p.status = 'confirmed'
          ), 0)::text`,
        })
        .from(paymentRequests)
        .where(scoped(scope).where(paymentRequests, eq(paymentRequests.id, row.paymentRequestId)));
      if (request !== undefined) outstanding = requestOutstanding(request);
    }

    return {
      ...dto,
      lines,
      proofDocumentIds: proofs.map((p) => p.id),
      requestOutstanding: outstanding,
    };
  }
}
