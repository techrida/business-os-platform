import type {
  PostingEventV2,
  BankEntryDto,
  BankEntryListQuery,
  ConfirmBankEntryBody,
  RecordBankEntryBody,
  ReverseBankEntryBody,
} from '@bos/contracts';
import {
  bankEntries,
  cashAccounts,
  companyBankAccounts,
  scoped,
  users,
  type BankEntryRow,
} from '@bos/db';
import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { kathmanduDateString } from '@bos/locale';
import { and, count, desc, eq, gte, inArray, isNull, lte, notInArray, or } from 'drizzle-orm';
import Decimal from 'decimal.js';

import { AuditService } from '../../platform/audit/audit.service';
import { liveGrantsOf } from '../../platform/authz/live-grants';
import type { Principal } from '../../platform/authz/principal';
import { RoleCache } from '../../platform/authz/role-cache';
import { isSoleEligible, otherEligibleUsers } from '../../platform/authz/sole-eligible';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SqlUsersStore } from '../../platform/users/users.store';
import { hiddenBankAccountIds } from './bank-access';
import {
  BANK_ERROR_CODES,
  BankError,
  invalidTransition,
  loadActiveAccount,
  runBankCommand,
  staleVersion,
  type BankErrorCode,
} from './bank-commands';
import { BankCaller } from './bank.caller';
import { isSourceReconciled } from './reconciliations/reconciled-source';
import {
  BANK_ENTRY_KIND_LABELS,
  entryAccountsViolation,
  entryComponents,
  entrySides,
  money2,
  userIdOf,
  type AccountRef,
} from './bank.rules';
import { LedgerService } from '../ledger/ledger.service';

export { BANK_ERROR_CODES, BankError, type BankErrorCode };

@Injectable()
export class BankEntriesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: BankCaller,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly money: MoneyService,
    private readonly numbering: NumberingService,
    private readonly notify: NotifyService,
    @Optional() private readonly roleCache: RoleCache = new RoleCache(db),
    @Optional() private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(query: BankEntryListQuery): Promise<{ items: BankEntryDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const hidden = await hiddenBankAccountIds(tx, scope, principal);
        const accountFilter = query.accountId
          ? or(
              eq(bankEntries.fromBankAccountId, query.accountId),
              eq(bankEntries.fromCashAccountId, query.accountId),
              eq(bankEntries.toBankAccountId, query.accountId),
              eq(bankEntries.toCashAccountId, query.accountId),
            )
          : undefined;
        const hiddenFilter =
          hidden.length > 0
            ? and(
                or(
                  isNull(bankEntries.fromBankAccountId),
                  notInArray(bankEntries.fromBankAccountId, hidden),
                ),
                or(
                  isNull(bankEntries.toBankAccountId),
                  notInArray(bankEntries.toBankAccountId, hidden),
                ),
              )
            : undefined;
        const where = scoped(scope).where(
          bankEntries,
          and(
            query.status ? eq(bankEntries.status, query.status) : undefined,
            query.kind ? eq(bankEntries.kind, query.kind) : undefined,
            accountFilter,
            query.from ? gte(bankEntries.entryDate, query.from) : undefined,
            query.to ? lte(bankEntries.entryDate, query.to) : undefined,
            hiddenFilter,
          ),
        );
        const countRows = await tx.select({ total: count() }).from(bankEntries).where(where);
        const total = countRows[0]?.total ?? 0;
        const rows = await tx
          .select()
          .from(bankEntries)
          .where(where)
          .orderBy(desc(bankEntries.entryDate), desc(bankEntries.createdAt), desc(bankEntries.id))
          .limit(query.limit)
          .offset(query.offset);
        const items = await Promise.all(rows.map((row) => this.toDto(tx, scope, row)));
        return { items, total };
      },
      READ_ONLY,
    );
  }

  record(body: RecordBankEntryBody, key: string): Promise<BankEntryDto> {
    const { scope, actor } = this.caller.current();
    return this.command('bank.entry.record', key, null, body, 201, async (tx) => {
      const violation = entryAccountsViolation(body);
      if (violation !== null) throw new BankError('BANK_ENTRY_ACCOUNTS_INVALID', violation);
      const { from, to } = entrySides(body);
      for (const account of [from, to]) {
        if (account !== null) await this.assertAccount(tx, scope, account, body.currency);
      }
      const isNpr = body.currency === 'NPR';
      if (!isNpr && body.fxRate !== undefined && (!body.fxSource || !body.fxDate)) {
        throw new BankError('FX_RATE_REQUIRED', 'Enter the exchange rate');
      }
      const amount = money2(body.amount);
      const [row] = await tx
        .insert(bankEntries)
        .values({
          ...scope,
          kind: body.kind,
          fromBankAccountId: body.fromBankAccountId ?? null,
          fromCashAccountId: body.fromCashAccountId ?? null,
          toBankAccountId: body.toBankAccountId ?? null,
          toCashAccountId: body.toCashAccountId ?? null,
          amount,
          currency: body.currency,
          entryDate: body.entryDate,
          reference: body.reference ?? null,
          memo: body.memo ?? null,
          status: 'recorded',
          recordedBy: userIdOf(actor),
          fxRate: isNpr ? null : (body.fxRate ?? null),
          fxSource: isNpr || body.fxRate === undefined ? null : (body.fxSource ?? null),
          fxDate: isNpr || body.fxRate === undefined ? null : (body.fxDate ?? null),
        })
        .returning();
      await this.audit.record(tx, {
        action: 'bank.entry.recorded',
        entityType: 'bank_entries',
        entityId: row!.id,
        after: { status: 'recorded', kind: row!.kind, amount, currency: row!.currency },
      });
      await this.notify.notifyRole(tx, 'finance', {
        title: 'A bank entry is waiting for confirmation',
        body: `${BANK_ENTRY_KIND_LABELS[row!.kind]}: ${row!.currency} ${amount}`,
        link: '/accounting/bank',
        dedupeKey: `bank_entry:${row!.id}:recorded`,
      });
      return this.toDto(tx, scope, row!);
    });
  }

  confirm(id: string, body: ConfirmBankEntryBody, key: string): Promise<BankEntryDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.command('bank.entry.confirm', key, id, body, 200, async (tx) => {
      const row = await this.lockEntry(tx, scope, id, principal);
      if (row.status !== 'recorded')
        throw invalidTransition(`A ${row.status} bank entry cannot be confirmed`);
      if (row.version !== body.expectedVersion) throw staleVersion();
      const confirmer = userIdOf(actor);
      let sole = false;
      let reason = '';
      if (confirmer === row.recordedBy) {
        sole = await this.soleEligibleToConfirm(tx, scope, principal);
        if (!sole) {
          throw new ForbiddenException({
            code: 'self_verification',
            reason: 'separation_of_duties',
            message: 'The person who recorded a bank entry cannot confirm it',
          });
        }
        reason = body.soleEligibleReason?.trim() ?? '';
        if (reason === '') {
          throw new BankError(
            'sole_eligible_reason_required',
            'You are the only person who may do this; give a reason',
          );
        }
      }
      const { from, to } = entrySides(row);
      for (const account of [from, to]) {
        if (account !== null) await this.assertAccount(tx, scope, account, row.currency);
      }
      let fxRate: string;
      let fxSource: string | null;
      let fxDate: string | null;
      let amountNpr: string;
      if (row.currency === 'NPR') {
        fxRate = '1';
        fxSource = null;
        fxDate = null;
        amountNpr = money2(row.amount);
      } else if (row.fxRate !== null) {
        fxRate = new Decimal(row.fxRate).toFixed();
        fxSource = row.fxSource;
        fxDate = row.fxDate;
        amountNpr = new Decimal(row.amount)
          .times(row.fxRate)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
          .toFixed(2);
      } else {
        const snapshot = await this.money.toNprSnapshot(
          tx,
          scope,
          { currency: row.currency, amount: row.amount },
          new Date(`${row.entryDate}T00:00:00+05:45`),
        );
        fxRate = snapshot.rate;
        fxSource = snapshot.rateSource;
        fxDate = snapshot.rateDate;
        amountNpr = snapshot.amountNpr;
      }
      const issued = await this.numbering.issue(
        tx,
        'BE',
        new Date(`${row.entryDate}T00:00:00+05:45`),
      );
      const event: PostingEventV2 = {
        eventType: 'finance.bank_entry.confirmed',
        sourceType: 'bank_entry',
        sourceId: row.id,
        accountingDate: row.entryDate,
        documentDate: row.entryDate,
        documentNumber: issued.number,
        currency: row.currency,
        fxRate,
        ...(fxSource ? { fxSource } : {}),
        ...(fxDate ? { fxDate } : {}),
        components: entryComponents(row, money2(row.amount), amountNpr),
      };
      await this.ledger.recordPosting(tx, scope, actor, event);
      const now = this.clock();
      const updated = await updateVersioned(tx, bankEntries, row.id, body.expectedVersion, {
        status: 'confirmed',
        confirmedBy: confirmer,
        confirmedAt: now,
        soleEligibleReason: sole ? reason : null,
        fxRate,
        fxSource,
        fxDate,
        amountNpr,
        number: issued.number,
        seq: issued.seq,
        fiscalYear: issued.fiscalYear,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'bank.entry.confirmed',
        entityType: 'bank_entries',
        entityId: row.id,
        before: { status: row.status },
        after: { status: 'confirmed', number: issued.number, amountNpr },
        ...(sole ? { meta: { soleEligibleReason: reason } } : {}),
      });
      return this.toDto(tx, scope, updated);
    });
  }

  reverse(id: string, body: ReverseBankEntryBody, key: string): Promise<BankEntryDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.command('bank.entry.reverse', key, id, body, 200, async (tx) => {
      const row = await this.lockEntry(tx, scope, id, principal);
      if (row.status !== 'confirmed')
        throw invalidTransition(`A ${row.status} bank entry cannot be reversed`);
      if (row.version !== body.expectedVersion) throw staleVersion();
      if (await isSourceReconciled(tx, scope, { sourceType: 'bank_entry', sourceId: row.id }))
        throw new BankError(
          'BANK_ENTRY_IN_RECONCILIATION',
          'This bank entry is matched in a submitted or approved bank reconciliation; reopen the reconciliation first',
        );
      const reason = body.reason.trim();
      const today = kathmanduDateString(this.clock());
      await this.ledger.recordPosting(tx, scope, actor, {
        eventType: 'finance.bank_entry.reversed',
        sourceType: 'bank_entry',
        sourceId: row.id,
        accountingDate: today,
        documentDate: today,
        documentNumber: row.number!,
        currency: row.currency,
        fxRate: new Decimal(row.fxRate!).toFixed(),
        components: [],
        reverses: {
          sourceType: 'bank_entry',
          sourceId: row.id,
          eventType: 'finance.bank_entry.confirmed',
        },
      });
      const updated = await updateVersioned(tx, bankEntries, row.id, body.expectedVersion, {
        status: 'reversed',
        reversalReason: reason,
        updatedAt: this.clock(),
      });
      await this.audit.record(tx, {
        action: 'bank.entry.reversed',
        entityType: 'bank_entries',
        entityId: row.id,
        before: { status: row.status },
        after: { status: 'reversed' },
        meta: { reason },
      });
      return this.toDto(tx, scope, updated);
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
    return runBankCommand(this.db, this.caller.current(), { command, key, id, body, status }, work);
  }

  private async lockEntry(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    principal: Principal,
  ): Promise<BankEntryRow> {
    const [row] = await tx
      .select()
      .from(bankEntries)
      .where(scoped(scope).where(bankEntries, eq(bankEntries.id, id)))
      .for('update');
    if (!row) throw new NotFoundException({ code: 'not_found', message: 'Bank entry not found' });
    const hidden = new Set(await hiddenBankAccountIds(tx, scope, principal));
    if (
      [row.fromBankAccountId, row.toBankAccountId].some(
        (accountId) => accountId && hidden.has(accountId),
      )
    ) {
      throw new NotFoundException({ code: 'not_found', message: 'Bank entry not found' });
    }
    return row;
  }

  private async assertAccount(
    tx: DbTransaction,
    scope: TxScope,
    account: AccountRef,
    currency: string,
  ): Promise<void> {
    await loadActiveAccount(tx, scope, this.caller.current().principal, account, {
      currency,
      errorCode: 'BANK_ENTRY_ACCOUNTS_INVALID',
      errorMessage: 'Choose two different active accounts',
    });
  }

  private async toDto(tx: DbTransaction, scope: TxScope, row: BankEntryRow): Promise<BankEntryDto> {
    const bankIds = [row.fromBankAccountId, row.toBankAccountId].filter(
      (id): id is string => id !== null,
    );
    const cashIds = [row.fromCashAccountId, row.toCashAccountId].filter(
      (id): id is string => id !== null,
    );
    const banks = bankIds.length
      ? await tx
          .select({ id: companyBankAccounts.id, name: companyBankAccounts.name })
          .from(companyBankAccounts)
          .where(
            and(scoped(scope).where(companyBankAccounts), inArray(companyBankAccounts.id, bankIds)),
          )
      : [];
    const cash = cashIds.length
      ? await tx
          .select({ id: cashAccounts.id, name: cashAccounts.name })
          .from(cashAccounts)
          .where(and(scoped(scope).where(cashAccounts), inArray(cashAccounts.id, cashIds)))
      : [];
    const [recordedBy] = await tx
      .select({ name: users.displayName })
      .from(users)
      .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, row.recordedBy)));
    const names = new Map([...banks, ...cash].map((account) => [account.id, account.name]));
    return {
      id: row.id,
      number: row.number,
      seq: row.seq,
      fiscalYear: row.fiscalYear,
      kind: row.kind,
      fromBankAccountId: row.fromBankAccountId,
      fromCashAccountId: row.fromCashAccountId,
      toBankAccountId: row.toBankAccountId,
      toCashAccountId: row.toCashAccountId,
      amount: money2(row.amount),
      currency: row.currency,
      entryDate: row.entryDate,
      reference: row.reference,
      memo: row.memo,
      status: row.status,
      recordedBy: row.recordedBy,
      confirmedBy: row.confirmedBy,
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      soleEligibleReason: row.soleEligibleReason,
      reversalReason: row.reversalReason,
      fxRate: row.fxRate === null ? null : new Decimal(row.fxRate).toFixed(),
      fxSource: row.fxSource,
      fxDate: row.fxDate,
      amountNpr: row.amountNpr === null ? null : money2(row.amountNpr),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      fromAccountName:
        row.fromBankAccountId !== null
          ? (names.get(row.fromBankAccountId) ?? null)
          : row.fromCashAccountId !== null
            ? (names.get(row.fromCashAccountId) ?? null)
            : null,
      toAccountName:
        row.toBankAccountId !== null
          ? (names.get(row.toBankAccountId) ?? null)
          : row.toCashAccountId !== null
            ? (names.get(row.toCashAccountId) ?? null)
            : null,
      recordedByName: recordedBy?.name ?? '',
    };
  }

  private async soleEligibleToConfirm(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
  ): Promise<boolean> {
    if (!principal.roles.includes('founder')) return false;
    const live = await liveGrantsOf(
      tx,
      { users: new SqlUsersStore(this.db), grants: this.roleCache },
      scope,
      principal.userId,
    );
    if (live.status !== 'active' || !live.roles.includes('founder')) return false;
    const others = await otherEligibleUsers(
      tx,
      { grants: this.roleCache.tableOn(tx) },
      scope,
      'bank.entry.confirm',
      { excludeUserIds: [principal.userId], entityScoped: true },
    );
    return isSoleEligible(principal.roles, others);
  }
}
