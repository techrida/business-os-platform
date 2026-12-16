import type { Readable } from 'node:stream';

import type {
  DocumentVersionDto,
  PayoutDetailDto,
  RecordTaxPaymentBody,
  TaxPaymentKind,
  TaxProofFileBody,
} from '@bos/contracts';
import {
  cashAccounts,
  companyBankAccounts,
  documentVersions,
  documents,
  payoutLines,
  payouts,
  scoped,
  taxPayments,
  taxReturns,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { PayoutReadService } from '../../payouts/payout-read.service';
import { redactPayout } from '../../payouts/payout-redaction';
import { LIVE_PAYOUT_STATUSES } from '../../payouts/payout.rules';
import { PayoutError, PayoutsService } from '../../payouts/payouts.service';
import { deductedRows } from '../tds/tds-registers.service';
import type { VatPeriod } from './tax-return.reader';
import { TaxReturnReader } from './tax-return.reader';
import { TaxReturnsCaller } from './tax-returns.caller';
import { TaxReturnError } from './tax-returns.service';

export const TAX_PAYMENT_AUDIT_ENTITY = 'tax_payments';

const invalidAccount = () =>
  new UnprocessableEntityException({
    code: 'BANK_ACCOUNT_INVALID',
    message: 'This account is not an active account of your company',
  });
const forbidden = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });

/** `bankReferenceKey` in SQL: runs of white space become one space, then trim and lower case. */
const referenceKeySql = (value: SQL) =>
  sql`lower(btrim(regexp_replace(${value}, '[[:space:]]+', ' ', 'g')))`;

@Injectable()
export class TaxPaymentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: TaxReturnsCaller,
    private readonly documents: DocumentsService,
    private readonly notify: NotifyService,
    private readonly payouts: PayoutsService,
    private readonly read: PayoutReadService,
    private readonly reader: TaxReturnReader,
  ) {}

  record(body: RecordTaxPaymentBody, idempotencyKey: string): Promise<PayoutDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    if (actor.kind !== 'user' || principal.orgKind !== 'staff') return Promise.reject(forbidden());
    const user = actor.id;
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'tax.payment.record', key: idempotencyKey, body },
        async () => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${`tax.payment:${scope.organizationId}`}))`,
          );
          let account: { id: string; status: string; currency: string } | undefined;
          if (body.fromBankAccountId !== undefined) {
            [account] = await tx
              .select({
                id: companyBankAccounts.id,
                status: companyBankAccounts.status,
                currency: companyBankAccounts.currency,
              })
              .from(companyBankAccounts)
              .where(
                scoped(scope).where(
                  companyBankAccounts,
                  eq(companyBankAccounts.id, body.fromBankAccountId),
                ),
              )
              .for('share');
          } else if (body.fromCashAccountId !== undefined) {
            [account] = await tx
              .select({
                id: cashAccounts.id,
                status: cashAccounts.status,
                currency: cashAccounts.currency,
              })
              .from(cashAccounts)
              .where(scoped(scope).where(cashAccounts, eq(cashAccounts.id, body.fromCashAccountId)))
              .for('share');
          }
          if (account === undefined || account.status === 'retired') throw invalidAccount();
          if (account.currency !== 'NPR') {
            throw new PayoutError(
              'PAYOUT_ACCOUNT_CURRENCY',
              `The paying account holds ${account.currency}, tax is paid in NPR`,
            );
          }
          for (const line of body.lines) {
            const period = await this.reader.period(tx, scope, line.fiscalPeriodId);
            if (period === undefined) {
              throw new NotFoundException({
                code: 'not_found',
                message: 'Fiscal period not found',
              });
            }
            const left = await this.remaining(tx, scope, line.kind, period);
            if (new Dec(line.amount).gt(new Dec(left))) {
              throw new TaxReturnError(
                'TAX_PAYMENT_EXCEEDS_LIABILITY',
                'The payment is more than the tax owed',
                { kind: line.kind, fiscalPeriodId: period.id, remainingNpr: left },
              );
            }
          }
          if (body.bankReference !== undefined && body.fromBankAccountId !== undefined) {
            const accountKey = `bank:${body.fromBankAccountId.toLowerCase()}`;
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtextextended(${`payout_ref:${scope.tenantId}:${accountKey}:`} || ${referenceKeySql(sql`${body.bankReference}::text`)}, 0))`,
            );
            const [clash] = await tx
              .select({ id: payouts.id })
              .from(payouts)
              .where(
                and(
                  scoped(scope).where(
                    payouts,
                    eq(payouts.fromBankAccountId, body.fromBankAccountId),
                  ),
                  inArray(payouts.status, [...LIVE_PAYOUT_STATUSES]),
                  sql`${payouts.bankReference} IS NOT NULL`,
                  sql`${referenceKeySql(sql`${payouts.bankReference}`)} = ${referenceKeySql(sql`${body.bankReference}::text`)}`,
                ),
              )
              .limit(1);
            if (clash !== undefined) {
              throw new PayoutError(
                'DUPLICATE_BANK_REFERENCE',
                'Another payment from this account already has this bank reference',
                { payoutId: clash.id },
              );
            }
          }
          const amount = body.lines
            .reduce((sum, line) => sum.plus(new Dec(line.amount)), new Dec(0))
            .toFixed(2);
          const [payout] = await tx
            .insert(payouts)
            .values({
              ...scope,
              payeeKind: 'tax_authority',
              vendorId: null,
              employeeId: null,
              direction: 'pay',
              paymentRequestId: null,
              method: body.method,
              fromBankAccountId: body.fromBankAccountId ?? null,
              fromCashAccountId: body.fromCashAccountId ?? null,
              chequeId: null,
              payeeBankLast4: null,
              currency: 'NPR',
              amount,
              paidOn: body.paidOn,
              bankReference: body.bankReference ?? null,
              status: 'recorded',
              recordedBy: user,
              fxRate: null,
              fxSource: null,
              fxDate: null,
            })
            .returning();
          if (payout === undefined) throw new Error('payout insert returned no row');
          for (const [index, line] of body.lines.entries()) {
            const [tp] = await tx
              .insert(taxPayments)
              .values({
                ...scope,
                kind: line.kind,
                fiscalPeriodId: line.fiscalPeriodId,
                amount: line.amount,
                payoutId: payout.id,
                voucherReference: line.voucherReference ?? null,
                createdBy: user,
              })
              .returning();
            if (tp === undefined) throw new Error('tax payment insert returned no row');
            await tx.insert(payoutLines).values({
              ...scope,
              payoutId: payout.id,
              lineNo: index + 1,
              sourceKind: 'tax_liability',
              taxPaymentId: tp.id,
              paymentRequestLineId: null,
              openItemId: null,
              handoffId: null,
              amount: line.amount,
            });
            await this.audit.record(tx, {
              action: 'tax.payment.recorded',
              entityType: TAX_PAYMENT_AUDIT_ENTITY,
              entityId: tp.id,
              after: {
                kind: line.kind,
                fiscalPeriodId: line.fiscalPeriodId,
                amount: line.amount,
                payoutId: payout.id,
              },
            });
          }
          if (body.proofDocumentIds !== undefined) {
            await this.payouts.linkProofs(tx, scope, actor, payout, body.proofDocumentIds);
          }
          await this.audit.record(tx, {
            action: 'payables.payout.recorded',
            entityType: 'payouts',
            entityId: payout.id,
            after: {
              status: 'recorded',
              amount,
              currency: 'NPR',
              payee_kind: 'tax_authority',
            },
          });
          await this.notify.notifyRole(tx, 'finance', {
            title: 'A payment is waiting for confirmation',
            body: `Inland Revenue Department: NPR ${amount}`,
            link: `/payables/payouts/${payout.id}`,
            dedupeKey: `payout:${payout.id}:recorded`,
          });
          const detail = await this.read.detail(tx, scope, payout.id);
          if (detail === undefined) throw new Error(`payout ${payout.id} vanished`);
          const shown = redactPayout(principal, detail, ['tax_liability']);
          if (shown === null) throw new Error('tax payout was hidden from its recorder');
          return { status: 201, response: shown };
        },
      );
      return done.response;
    });
  }

  async createProofFile(
    body: TaxProofFileBody,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      let ownerId: string;
      if (body.ownerType === 'tax_return') {
        const [row] = await tx
          .select({ status: taxReturns.status })
          .from(taxReturns)
          .where(scoped(scope).where(taxReturns, eq(taxReturns.id, body.taxReturnId ?? '')));
        if (row === undefined) {
          throw new NotFoundException({ code: 'not_found', message: 'Tax return not found' });
        }
        if (row.status !== 'draft' && row.status !== 'prepared') {
          throw new ConflictException({
            code: 'invalid_transition',
            message: 'Filing proof can be added only before the return is filed',
          });
        }
        ownerId = body.taxReturnId!;
      } else {
        ownerId = scope.organizationId;
      }
      const created = await this.documents.create(tx, {
        ownerType: body.ownerType,
        ownerId,
        filename: body.filename,
        declaredMime: body.declaredMime,
        sizeBytes: body.sizeBytes,
      });
      return {
        ...created,
        uploadPath: `/v1/tax/proof-files/${created.documentId}/versions/${created.versionId}/content`,
      };
    });
  }

  async receiveProofFile(
    documentId: string,
    versionId: string,
    src: Readable,
    contentLength: number,
  ): Promise<DocumentVersionDto> {
    const { scope, actor } = this.caller.current();
    const found = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await tx
          .select({ versionId: documentVersions.id })
          .from(documentVersions)
          .innerJoin(
            documents,
            and(
              eq(documents.tenantId, documentVersions.tenantId),
              eq(documents.organizationId, documentVersions.organizationId),
              eq(documents.id, documentVersions.documentId),
            ),
          )
          .where(
            and(
              scoped(scope).where(documents, eq(documents.id, documentId)),
              inArray(documents.ownerType, ['tax_return', 'tax_payment']),
              isNull(documents.removedAt),
              eq(documentVersions.id, versionId),
              eq(documentVersions.documentId, documentId),
            ),
          )
          .limit(1),
      READ_ONLY,
    );
    if (found.length === 0) {
      throw new NotFoundException({ code: 'not_found', message: 'File not found' });
    }
    return this.documents.receiveContent(versionId, src, contentLength, {
      documentId,
      who: { scope, actor },
    });
  }

  /** Liability of one tax and month less every live (recorded or confirmed) payment of it. */
  async remaining(
    tx: DbTransaction,
    scope: TxScope,
    kind: TaxPaymentKind,
    period: VatPeriod,
  ): Promise<string> {
    let owed = new Dec(0);
    if (kind === 'vat') {
      const [row] = await tx
        .select({ figures: taxReturns.figures })
        .from(taxReturns)
        .where(
          scoped(scope).where(
            taxReturns,
            and(
              eq(taxReturns.kind, 'vat'),
              eq(taxReturns.fiscalPeriodId, period.id),
              inArray(taxReturns.status, ['prepared', 'filed']),
            ),
          ),
        )
        .orderBy(desc(taxReturns.revision))
        .limit(1);
      owed = new Dec(row?.figures?.netPayableNpr ?? '0.00');
    } else {
      const rows = await deductedRows(tx, scope, {
        from: period.startDate,
        to: period.endDate,
      });
      owed = rows.reduce((sum, r) => sum.plus(new Dec(r.row.tdsNpr)), new Dec(0));
    }
    const [liveRow] = await tx
      .select({ total: sql<string>`coalesce(sum(${taxPayments.amount}), 0)` })
      .from(taxPayments)
      .innerJoin(
        payouts,
        and(
          eq(payouts.tenantId, taxPayments.tenantId),
          eq(payouts.organizationId, taxPayments.organizationId),
          eq(payouts.id, taxPayments.payoutId),
        ),
      )
      .where(
        scoped(scope).where(
          taxPayments,
          and(
            eq(taxPayments.kind, kind),
            eq(taxPayments.fiscalPeriodId, period.id),
            inArray(payouts.status, [...LIVE_PAYOUT_STATUSES]),
          ),
        ),
      );
    const live = new Dec(liveRow?.total ?? '0');
    return owed.minus(live).toFixed(2);
  }
}
