import type {
  CashAccountDto,
  CreateCashAccountBody,
  RetireCashAccountBody,
  UpdateCashAccountBody,
} from '@bos/contracts';
import { cashAccounts, scoped, users } from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { DB, type Db } from '../../platform/db/db.module';
import { withIdempotency, updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { FINANCE_SETTINGS_EDITORS } from '../../platform/settings/settings-access';
import { BankError } from './bank-entries.service';
import { BankCaller } from './bank.caller';
import { BankBookService } from './bank-book.service';

type CashAccountRow = typeof cashAccounts.$inferSelect;

const forbidden = (reason: 'no_permission' | 'inactive_user') =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

const staleVersion = () =>
  new ConflictException({
    code: 'conflict',
    message: 'This record was changed by someone else; reload it and try again',
  });

@Injectable()
export class CashAccountsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: BankCaller,
    private readonly audit: AuditService,
    private readonly book: BankBookService,
  ) {}

  async list(): Promise<CashAccountDto[]> {
    const { principal, scope, actor } = this.caller.current();
    if (principal.orgKind !== 'staff' || principal.status !== 'active')
      throw forbidden(principal.status === 'active' ? 'no_permission' : 'inactive_user');
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select({ account: cashAccounts, custodianName: users.displayName })
          .from(cashAccounts)
          .leftJoin(
            users,
            and(
              eq(users.tenantId, cashAccounts.tenantId),
              eq(users.id, cashAccounts.custodianUserId),
            ),
          )
          .where(scoped(scope).where(cashAccounts))
          .orderBy(asc(sql`lower(${cashAccounts.name})`), asc(cashAccounts.id));
        return Promise.all(
          rows.map(async ({ account, custodianName }) =>
            this.toDto(
              account,
              custodianName,
              await this.book.balanceOf(tx, scope, { kind: 'cash', id: account.id }),
            ),
          ),
        );
      },
      READ_ONLY,
    );
  }

  create(body: CreateCashAccountBody, key: string): Promise<CashAccountDto> {
    return this.command('bank.cash_account.create', key, null, body, 201, async (tx, scope) => {
      await this.assertCustodian(tx, scope, body.custodianUserId);
      try {
        const [row] = await tx
          .insert(cashAccounts)
          .values({
            ...scope,
            name: body.name,
            currency: body.currency,
            custodianUserId: body.custodianUserId ?? null,
          })
          .returning();
        if (!row) throw new Error('cash account insert returned no row');
        const result = await this.toDtoInTx(tx, scope, row);
        await this.audit.record(tx, {
          action: 'bank.cash_account.created',
          entityType: 'cash_accounts',
          entityId: row.id,
          after: result,
        });
        return result;
      } catch (error) {
        this.throwNameConflict(error);
      }
    });
  }

  update(id: string, body: UpdateCashAccountBody, key: string): Promise<CashAccountDto> {
    return this.command('bank.cash_account.update', key, id, body, 200, async (tx, scope) => {
      const before = await this.lock(tx, scope, id);
      if (before.status !== 'active') {
        throw new ConflictException({
          code: 'invalid_transition',
          message: 'A retired cash account cannot be changed',
        });
      }
      if (before.version !== body.expectedVersion) throw staleVersion();
      const custodianUserId = body.account.custodianUserId;
      if (typeof custodianUserId === 'string')
        await this.assertCustodian(tx, scope, custodianUserId);
      try {
        const changes = {
          ...(body.account.name === undefined ? {} : { name: body.account.name }),
          ...(custodianUserId === undefined ? {} : { custodianUserId }),
          updatedAt: new Date(),
        };
        const row = await updateVersioned(tx, cashAccounts, id, body.expectedVersion, {
          ...changes,
        });
        if (!row) throw new Error('cash account update returned no row');
        const result = await this.toDtoInTx(tx, scope, row);
        await this.audit.record(tx, {
          action: 'bank.cash_account.updated',
          entityType: 'cash_accounts',
          entityId: id,
          before: await this.toDtoInTx(tx, scope, before),
          after: result,
        });
        return result;
      } catch (error) {
        this.throwNameConflict(error);
      }
    });
  }

  retire(id: string, body: RetireCashAccountBody, key: string): Promise<CashAccountDto> {
    return this.command('bank.cash_account.retire', key, id, body, 200, async (tx, scope) => {
      const before = await this.lock(tx, scope, id);
      if (before.status === 'retired') return this.toDtoInTx(tx, scope, before);
      if (before.version !== body.expectedVersion) throw staleVersion();
      const balance = await this.book.balanceOf(tx, scope, { kind: 'cash', id });
      if (balance !== '0.00') {
        throw new BankError(
          'cash_account_has_balance',
          'A cash account with a balance cannot be retired',
        );
      }
      const now = new Date();
      const row = await updateVersioned(tx, cashAccounts, id, body.expectedVersion, {
        status: 'retired',
        retiredAt: now,
        updatedAt: now,
      });
      const result = await this.toDtoInTx(tx, scope, row);
      await this.audit.record(tx, {
        action: 'bank.cash_account.retired',
        entityType: 'cash_accounts',
        entityId: id,
        before: await this.toDtoInTx(tx, scope, before),
        after: result,
      });
      return result;
    });
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope) => Promise<T>,
  ): Promise<T> {
    const { scope, actor, principal } = this.caller.current();
    if (principal.orgKind !== 'staff' || principal.status !== 'active')
      throw forbidden(principal.status === 'active' ? 'no_permission' : 'inactive_user');
    if (!FINANCE_SETTINGS_EDITORS.some((action) => can(principal, action).allowed))
      throw forbidden('no_permission');
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope) }),
      );
      return done.response;
    });
  }

  private async assertCustodian(
    tx: DbTransaction,
    scope: TxScope,
    userId: string | undefined,
  ): Promise<void> {
    if (userId === undefined) return;
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(eq(users.tenantId, scope.tenantId), eq(users.id, userId), eq(users.status, 'active')),
      );
    if (!user)
      throw new BankError('BANK_ACCOUNT_INVALID', 'Choose an active person as the custodian');
  }

  private async lock(tx: DbTransaction, scope: TxScope, id: string): Promise<CashAccountRow> {
    const [row] = await tx
      .select()
      .from(cashAccounts)
      .where(scoped(scope).where(cashAccounts, eq(cashAccounts.id, id)))
      .for('update');
    if (!row) throw new NotFoundException({ code: 'not_found', message: 'Cash account not found' });
    return row;
  }

  private async toDtoInTx(
    tx: DbTransaction,
    scope: TxScope,
    row: CashAccountRow,
  ): Promise<CashAccountDto> {
    const [person] = row.custodianUserId
      ? await tx
          .select({ name: users.displayName })
          .from(users)
          .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, row.custodianUserId)))
      : [];
    const balance = await this.book.balanceOf(tx, scope, { kind: 'cash', id: row.id });
    return this.toDto(row, person?.name ?? null, balance);
  }

  private toDto(
    row: CashAccountRow,
    custodianName: string | null,
    balance: string,
  ): CashAccountDto {
    return {
      id: row.id,
      name: row.name,
      currency: row.currency,
      custodianUserId: row.custodianUserId,
      status: row.status,
      retiredAt: row.retiredAt?.toISOString() ?? null,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      custodianName,
      balance,
    };
  }

  private throwNameConflict(error: unknown): never {
    const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
    if (pg?.code === '23505' && pg.constraint === 'cash_accounts_tenant_org_name_unique') {
      throw new BankError('cash_account_name_taken', 'Another cash account already has this name');
    }
    throw error;
  }
}
