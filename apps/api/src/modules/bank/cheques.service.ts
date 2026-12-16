import type {
  BounceChequeBody,
  CancelChequeBody,
  ChequeDto,
  ChequeListQuery,
  ClearChequeBody,
  RegisterChequeBody,
} from '@bos/contracts';
import { cheques, companyBankAccounts, payments, payouts, scoped, type ChequeRow } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, count, desc, eq, notInArray } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { PaymentsService } from '../payments/payments.service';
import { PayoutsService } from '../payouts/payouts.service';
import { BankError } from './bank-entries.service';
import { hiddenBankAccountIds } from './bank-access';
import { BankCaller } from './bank.caller';
import { money2 } from './bank.rules';

const staleVersion = () =>
  new ConflictException({
    code: 'conflict',
    message: 'This record was changed by someone else; reload it and try again',
  });

const invalidTransition = (message: string) =>
  new ConflictException({ code: 'invalid_transition', message });

@Injectable()
export class ChequesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: BankCaller,
    private readonly audit: AuditService,
    private readonly payments: PaymentsService,
    private readonly payouts: PayoutsService,
    @Optional() private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(query: ChequeListQuery): Promise<{ items: ChequeDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const hidden = await hiddenBankAccountIds(tx, scope, principal);
        const where = scoped(scope).where(
          cheques,
          and(
            query.status ? eq(cheques.status, query.status) : undefined,
            query.direction ? eq(cheques.direction, query.direction) : undefined,
            query.bankAccountId ? eq(cheques.bankAccountId, query.bankAccountId) : undefined,
            hidden.length > 0 ? notInArray(cheques.bankAccountId, hidden) : undefined,
          ),
        );
        const countRows = await tx.select({ total: count() }).from(cheques).where(where);
        const total = countRows[0]?.total ?? 0;
        const rows = await tx
          .select({ cheque: cheques, bankAccountName: companyBankAccounts.name })
          .from(cheques)
          .innerJoin(
            companyBankAccounts,
            and(
              eq(companyBankAccounts.tenantId, cheques.tenantId),
              eq(companyBankAccounts.organizationId, cheques.organizationId),
              eq(companyBankAccounts.id, cheques.bankAccountId),
            ),
          )
          .where(where)
          .orderBy(desc(cheques.chequeDate), desc(cheques.createdAt), desc(cheques.id))
          .limit(query.limit)
          .offset(query.offset);
        return {
          items: rows.map(({ cheque, bankAccountName }) => this.toDto(cheque, bankAccountName)),
          total,
        };
      },
      READ_ONLY,
    );
  }

  register(body: RegisterChequeBody, key: string): Promise<ChequeDto> {
    const { scope, principal } = this.caller.current();
    return this.command('bank.cheque.register', key, null, body, 201, async (tx) => {
      const hidden = new Set(await hiddenBankAccountIds(tx, scope, principal));
      const [account] = await tx
        .select({
          name: companyBankAccounts.name,
          status: companyBankAccounts.status,
          currency: companyBankAccounts.currency,
        })
        .from(companyBankAccounts)
        .where(
          scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, body.bankAccountId)),
        )
        .for('share');
      if (
        !account ||
        account.status !== 'active' ||
        account.currency !== body.currency ||
        hidden.has(body.bankAccountId)
      ) {
        throw new BankError(
          'BANK_ACCOUNT_INVALID',
          'Choose an active bank account of this company',
        );
      }
      if (
        (body.payoutId !== undefined && body.direction !== 'issued') ||
        (body.paymentId !== undefined && body.direction !== 'received')
      ) {
        throw new BadRequestException({
          code: 'bad_request',
          message: 'A cheque links to a payout when issued and to a receipt when received',
        });
      }

      let payout: typeof payouts.$inferSelect | undefined;
      if (body.payoutId !== undefined) {
        [payout] = await tx
          .select()
          .from(payouts)
          .where(scoped(scope).where(payouts, eq(payouts.id, body.payoutId)))
          .for('update');
        if (!payout)
          throw new NotFoundException({ code: 'not_found', message: 'Payment not found' });
        if (
          payout.fromBankAccountId !== body.bankAccountId ||
          payout.currency !== body.currency ||
          money2(payout.amount) !== money2(body.amount)
        ) {
          throw new BankError(
            'BANK_ACCOUNT_INVALID',
            "The cheque must match the payment's account, currency and amount",
          );
        }
        await this.assertNoActiveLink(tx, scope, 'payout', body.payoutId);
      }
      if (body.paymentId !== undefined) {
        const [payment] = await tx
          .select()
          .from(payments)
          .where(scoped(scope).where(payments, eq(payments.id, body.paymentId)))
          .for('update');
        if (!payment)
          throw new NotFoundException({ code: 'not_found', message: 'Payment not found' });
        if (payment.currency !== body.currency || money2(payment.amount) !== money2(body.amount)) {
          throw new BankError(
            'BANK_ACCOUNT_INVALID',
            "The cheque must match the payment's account, currency and amount",
          );
        }
        await this.assertNoActiveLink(tx, scope, 'payment', body.paymentId);
      }

      let row: ChequeRow;
      try {
        const [inserted] = await tx
          .insert(cheques)
          .values({
            ...scope,
            direction: body.direction,
            bankAccountId: body.bankAccountId,
            chequeNo: body.chequeNo,
            chequeDate: body.chequeDate,
            amount: money2(body.amount),
            currency: body.currency,
            partyName: body.partyName,
            payoutId: body.payoutId ?? null,
            paymentId: body.paymentId ?? null,
            status: 'open',
          })
          .returning();
        if (!inserted) throw new Error('cheque insert returned no row');
        row = inserted;
      } catch (error) {
        const pg = error as {
          cause?: { code?: string; constraint?: string };
          code?: string;
          constraint?: string;
        };
        if (
          (pg.cause?.code ?? pg.code) === '23505' &&
          (pg.cause?.constraint ?? pg.constraint) ===
            'cheques_tenant_org_account_direction_no_unique'
        ) {
          throw new BankError(
            'CHEQUE_NUMBER_TAKEN',
            'This cheque number is already registered for this account',
          );
        }
        throw error;
      }
      if (payout?.status === 'recorded' && payout.chequeId === null) {
        await tx
          .update(payouts)
          .set({ chequeId: row!.id, updatedAt: this.clock() })
          .where(scoped(scope).where(payouts, eq(payouts.id, payout.id)));
      }
      await this.audit.record(tx, {
        action: 'bank.cheque.registered',
        entityType: 'cheques',
        entityId: row!.id,
        after: {
          status: 'open',
          direction: row!.direction,
          chequeNo: row!.chequeNo,
          amount: money2(row!.amount),
        },
      });
      return this.toDto(row!, account.name);
    });
  }

  clear(id: string, body: ClearChequeBody, key: string): Promise<ChequeDto> {
    const { scope, principal } = this.caller.current();
    return this.command('bank.cheque.clear', key, id, body, 200, async (tx) => {
      const row = await this.lock(tx, scope, id, principal);
      if (row.status !== 'open')
        throw invalidTransition(`A ${row.status} cheque cannot be cleared`);
      if (row.version !== body.expectedVersion) throw staleVersion();
      const updated = await updateVersioned(tx, cheques, id, body.expectedVersion, {
        status: 'cleared',
        clearedOn: body.clearedOn,
        updatedAt: this.clock(),
      });
      await this.audit.record(tx, {
        action: 'bank.cheque.cleared',
        entityType: 'cheques',
        entityId: id,
        before: { status: row.status },
        after: { status: 'cleared', clearedOn: body.clearedOn },
      });
      return this.dtoInTx(tx, scope, updated);
    });
  }

  bounce(id: string, body: BounceChequeBody, key: string): Promise<ChequeDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.command('bank.cheque.bounce', key, id, body, 200, async (tx) => {
      const row = await this.lock(tx, scope, id, principal);
      if (row.status !== 'open') throw invalidTransition(`A ${row.status} cheque cannot bounce`);
      if (row.version !== body.expectedVersion) throw staleVersion();
      const reason = body.reason.trim();
      const sourceReason = `Cheque ${row.chequeNo} bounced: ${reason}`.slice(0, 500);
      let reversed: 'payout' | 'payment' | null = null;
      if (row.direction === 'issued' && row.payoutId !== null) {
        if (!can(principal, 'payables.payout.confirm').allowed) {
          throw new ForbiddenException({
            code: 'forbidden',
            message: 'Your roles do not include reversing payments made',
            reason: 'no_permission',
          });
        }
        const [payout] = await tx
          .select({ status: payouts.status, version: payouts.version })
          .from(payouts)
          .where(scoped(scope).where(payouts, eq(payouts.id, row.payoutId)))
          .for('update');
        if (payout?.status !== 'confirmed') {
          throw new BankError(
            'CHEQUE_SOURCE_NOT_REVERSIBLE',
            'The payment of this cheque cannot be reversed now',
          );
        }
        await this.payouts.reverse(tx, scope, actor, row.payoutId, {
          expectedVersion: payout.version,
          reason: sourceReason,
        });
        reversed = 'payout';
      } else if (row.direction === 'received' && row.paymentId !== null) {
        const [payment] = await tx
          .select({ status: payments.status, version: payments.version })
          .from(payments)
          .where(scoped(scope).where(payments, eq(payments.id, row.paymentId)))
          .for('update');
        if (payment?.status !== 'verified') {
          throw new BankError(
            'CHEQUE_SOURCE_NOT_REVERSIBLE',
            'The payment of this cheque cannot be reversed now',
          );
        }
        await this.payments.reverseVerifiedInTx(tx, scope, actor, row.paymentId, {
          expectedVersion: payment.version,
          reason: sourceReason,
        });
        reversed = 'payment';
      }
      const updated = await updateVersioned(tx, cheques, id, body.expectedVersion, {
        status: 'bounced',
        updatedAt: this.clock(),
      });
      await this.audit.record(tx, {
        action: 'bank.cheque.bounced',
        entityType: 'cheques',
        entityId: id,
        before: { status: row.status },
        after: { status: 'bounced' },
        meta: { reason, reversed },
      });
      return this.dtoInTx(tx, scope, updated);
    });
  }

  cancel(id: string, body: CancelChequeBody, key: string): Promise<ChequeDto> {
    const { scope, principal } = this.caller.current();
    return this.command('bank.cheque.cancel', key, id, body, 200, async (tx) => {
      const row = await this.lock(tx, scope, id, principal);
      if (row.status !== 'open')
        throw invalidTransition(`A ${row.status} cheque cannot be cancelled`);
      if (row.version !== body.expectedVersion) throw staleVersion();
      const updated = await updateVersioned(tx, cheques, id, body.expectedVersion, {
        status: body.status,
        updatedAt: this.clock(),
      });
      await this.audit.record(tx, {
        action: 'bank.cheque.cancelled',
        entityType: 'cheques',
        entityId: id,
        before: { status: row.status },
        after: { status: body.status },
        meta: { reason: body.reason.trim() },
      });
      return this.dtoInTx(tx, scope, updated);
    });
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx) }),
      );
      return done.response;
    });
  }

  private async lock(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    principal: ReturnType<BankCaller['current']>['principal'],
  ): Promise<ChequeRow> {
    const [row] = await tx
      .select()
      .from(cheques)
      .where(scoped(scope).where(cheques, eq(cheques.id, id)))
      .for('update');
    const hidden = row
      ? new Set(await hiddenBankAccountIds(tx, scope, principal))
      : new Set<string>();
    if (!row || hidden.has(row.bankAccountId))
      throw new NotFoundException({ code: 'not_found', message: 'Cheque not found' });
    return row;
  }

  private async assertNoActiveLink(
    tx: DbTransaction,
    scope: TxScope,
    kind: 'payout' | 'payment',
    id: string,
  ): Promise<void> {
    const column = kind === 'payout' ? cheques.payoutId : cheques.paymentId;
    const [existing] = await tx
      .select({ id: cheques.id })
      .from(cheques)
      .where(
        and(
          scoped(scope).where(cheques),
          eq(column, id),
          notInArray(cheques.status, ['cancelled']),
        ),
      );
    if (existing)
      throw new ConflictException({
        code: 'conflict',
        message: `This ${kind === 'payout' ? 'payment' : 'receipt'} already has a cheque`,
      });
  }

  private async dtoInTx(tx: DbTransaction, scope: TxScope, row: ChequeRow): Promise<ChequeDto> {
    const [account] = await tx
      .select({ name: companyBankAccounts.name })
      .from(companyBankAccounts)
      .where(
        scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, row.bankAccountId)),
      );
    if (!account)
      throw new NotFoundException({ code: 'not_found', message: 'Bank account not found' });
    return this.toDto(row, account.name);
  }

  private toDto(row: ChequeRow, bankAccountName: string): ChequeDto {
    return {
      id: row.id,
      direction: row.direction,
      bankAccountId: row.bankAccountId,
      chequeNo: row.chequeNo,
      chequeDate: row.chequeDate,
      amount: money2(row.amount),
      currency: row.currency,
      partyName: row.partyName,
      payoutId: row.payoutId,
      paymentId: row.paymentId,
      status: row.status,
      clearedOn: row.clearedOn,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      bankAccountName,
    };
  }
}
