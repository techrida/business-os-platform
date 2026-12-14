import type {
  AssignDepositAccountBody,
  PostingEventV2,
  UnassignedDepositDto,
  UnassignedDepositListQuery,
} from '@bos/contracts';
import { cashAccounts, companyBankAccounts, parties, payments, scoped } from '@bos/db';
import { ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { and, asc, count, eq, isNull } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { LedgerService } from '../ledger/ledger.service';
import { BankError } from './bank-entries.service';
import { hiddenBankAccountIds } from './bank-access';
import { BankCaller } from './bank.caller';
import { kathmanduDay, money2 } from './bank.rules';

type PaymentRow = typeof payments.$inferSelect;

export const BANK_DEPOSITS_CLOCK = Symbol('BANK_DEPOSITS_CLOCK');

const staleVersion = () =>
  new ConflictException({
    code: 'conflict',
    message: 'This record was changed by someone else; reload it and try again',
  });

@Injectable()
export class ReceiptDepositsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: BankCaller,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    @Optional()
    @Inject(BANK_DEPOSITS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async listUnassigned(
    query: UnassignedDepositListQuery,
  ): Promise<{ items: UnassignedDepositDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const where = scoped(scope).where(
          payments,
          and(
            eq(payments.status, 'verified'),
            isNull(payments.depositBankAccountId),
            isNull(payments.depositCashAccountId),
          ),
        );
        const countRows = await tx
          .select({ total: count() })
          .from(payments)
          .innerJoin(
            parties,
            and(eq(parties.tenantId, payments.tenantId), eq(parties.id, payments.customerPartyId)),
          )
          .where(where);
        const total = countRows[0]?.total ?? 0;
        const rows = await tx
          .select({ payment: payments, customerName: parties.name })
          .from(payments)
          .innerJoin(
            parties,
            and(eq(parties.tenantId, payments.tenantId), eq(parties.id, payments.customerPartyId)),
          )
          .where(where)
          .orderBy(asc(payments.receivedOn), asc(payments.number))
          .limit(query.limit)
          .offset(query.offset);
        return {
          items: rows.map(({ payment, customerName }) => this.toDto(payment, customerName)),
          total,
        };
      },
      READ_ONLY,
    );
  }

  assign(
    paymentId: string,
    body: AssignDepositAccountBody,
    key: string,
  ): Promise<UnassignedDepositDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'payment.deposit_assign',
          key,
          body: { id: paymentId, body, organizationId: scope.organizationId },
        },
        async () => {
          const [payment] = await tx
            .select()
            .from(payments)
            .where(scoped(scope).where(payments, eq(payments.id, paymentId)))
            .for('update');
          if (!payment)
            throw new NotFoundException({ code: 'not_found', message: 'Payment not found' });
          if (payment.status !== 'verified') {
            throw new ConflictException({
              code: 'invalid_transition',
              message: 'Only a verified receipt gets a deposit account',
            });
          }
          if (payment.depositBankAccountId !== null || payment.depositCashAccountId !== null) {
            throw new BankError(
              'DEPOSIT_ALREADY_ASSIGNED',
              'This receipt already has a deposit account',
            );
          }
          if (payment.version !== body.expectedVersion) throw staleVersion();

          let accountCurrency: string | undefined;
          let isBank = false;
          let accountId = '';
          if (body.depositBankAccountId !== undefined) {
            isBank = true;
            accountId = body.depositBankAccountId;
            const hidden = new Set(await hiddenBankAccountIds(tx, scope, principal));
            const [account] = await tx
              .select({
                currency: companyBankAccounts.currency,
                status: companyBankAccounts.status,
              })
              .from(companyBankAccounts)
              .where(
                scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, accountId)),
              )
              .for('share');
            if (!account || account.status !== 'active' || hidden.has(accountId)) {
              throw new BankError(
                'BANK_ACCOUNT_INVALID',
                'Choose an active bank account of this company',
              );
            }
            accountCurrency = account.currency;
          } else {
            accountId = body.depositCashAccountId!;
            const [account] = await tx
              .select({ currency: cashAccounts.currency, status: cashAccounts.status })
              .from(cashAccounts)
              .where(scoped(scope).where(cashAccounts, eq(cashAccounts.id, accountId)))
              .for('share');
            if (!account || account.status !== 'active') {
              throw new BankError(
                'BANK_ACCOUNT_INVALID',
                'Choose an active bank account of this company',
              );
            }
            accountCurrency = account.currency;
          }
          if (accountCurrency !== payment.currency) {
            throw new BankError(
              'DEPOSIT_ACCOUNT_CURRENCY',
              'The deposit account holds another currency than this receipt',
            );
          }

          const now = this.clock();
          const updated = await updateVersioned(tx, payments, payment.id, body.expectedVersion, {
            depositBankAccountId: body.depositBankAccountId ?? null,
            depositCashAccountId: body.depositCashAccountId ?? null,
            updatedAt: now,
          });
          const event: PostingEventV2 = {
            eventType: 'finance.receipt.deposit_assigned',
            sourceType: 'payment',
            sourceId: payment.id,
            accountingDate: kathmanduDay(now),
            documentDate: payment.receivedOn,
            documentNumber: payment.number!,
            currency: payment.currency,
            fxRate: payment.fxRate === null ? '1' : payment.fxRate,
            ...(payment.fxSource ? { fxSource: payment.fxSource } : {}),
            ...(payment.fxDate ? { fxDate: payment.fxDate } : {}),
            party: { kind: 'customer', id: payment.customerPartyId! },
            components: [
              {
                key: 'deposit',
                amount: money2(payment.amount),
                amountNpr: money2(payment.amountNpr!),
                link: {
                  ownerType: isBank ? 'company_bank_account' : 'cash_account',
                  ownerId: accountId,
                },
              },
            ],
          };
          await this.ledger.recordPosting(tx, scope, actor, event);
          await this.audit.record(tx, {
            action: 'payment.deposit_assigned',
            entityType: 'payments',
            entityId: payment.id,
            before: { depositBankAccountId: null, depositCashAccountId: null },
            after: {
              depositBankAccountId: updated.depositBankAccountId,
              depositCashAccountId: updated.depositCashAccountId,
            },
          });
          const [customer] = await tx
            .select({ name: parties.name })
            .from(parties)
            .where(
              and(eq(parties.tenantId, scope.tenantId), eq(parties.id, payment.customerPartyId!)),
            );
          return { status: 200, response: this.toDto(updated, customer?.name ?? '') };
        },
      );
      return done.response;
    });
  }

  private toDto(payment: PaymentRow, customerName: string): UnassignedDepositDto {
    return {
      paymentId: payment.id,
      number: payment.number!,
      receivedOn: payment.receivedOn,
      customer: { id: payment.customerPartyId!, name: customerName },
      method: payment.method,
      currency: payment.currency,
      amount: money2(payment.amount),
      depositBankAccountId: payment.depositBankAccountId,
      depositCashAccountId: payment.depositCashAccountId,
      version: payment.version,
    };
  }
}
