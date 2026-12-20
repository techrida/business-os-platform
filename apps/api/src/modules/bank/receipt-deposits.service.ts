import type {
  AssignDepositAccountBody,
  PostingEventV2,
  UnassignedDepositDto,
  UnassignedDepositListQuery,
} from '@bos/contracts';
import { parties, payments, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { and, asc, count, eq, isNull } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { LedgerService } from '../ledger/ledger.service';
import {
  BankError,
  invalidTransition,
  loadActiveAccount,
  runBankCommand,
  staleVersion,
} from './bank-commands';
import { BankCaller } from './bank.caller';
import { money2 } from './bank.rules';

type PaymentRow = typeof payments.$inferSelect;

export const BANK_DEPOSITS_CLOCK = Symbol('BANK_DEPOSITS_CLOCK');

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
          .select({ payment: payments, customerName: parties.legalName })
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
    return runBankCommand(
      this.db,
      { scope, actor },
      { command: 'payment.deposit_assign', key, id: paymentId, body, status: 200 },
      async (tx) => {
        const [payment] = await tx
          .select()
          .from(payments)
          .where(scoped(scope).where(payments, eq(payments.id, paymentId)))
          .for('update');
        if (!payment)
          throw new NotFoundException({ code: 'not_found', message: 'Payment not found' });
        if (payment.status !== 'verified') {
          throw invalidTransition('Only a verified receipt gets a deposit account');
        }
        if (payment.depositBankAccountId !== null || payment.depositCashAccountId !== null) {
          throw new BankError(
            'DEPOSIT_ALREADY_ASSIGNED',
            'This receipt already has a deposit account',
          );
        }
        if (payment.version !== body.expectedVersion) throw staleVersion();

        const isBank = body.depositBankAccountId !== undefined;
        const accountId = isBank ? body.depositBankAccountId! : body.depositCashAccountId!;
        const account = await loadActiveAccount(tx, scope, principal, {
          kind: isBank ? 'bank' : 'cash',
          id: accountId,
        });
        if (account.currency !== payment.currency) {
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
          accountingDate: kathmanduDateString(now),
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
          .select({ name: parties.legalName })
          .from(parties)
          .where(
            and(eq(parties.tenantId, scope.tenantId), eq(parties.id, payment.customerPartyId!)),
          );
        return this.toDto(updated, customer?.name ?? '');
      },
    );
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
