// Bank accounts of an employee (P7 unit H02; AC-6): the number sealed with the field cipher (the row id as AAD) and
// shown as its last four; at most one active primary per employee. Every writer of the primary flag first locks the
// employee row, so two writers for one employee queue. A reveal is audited.
import { randomUUID } from 'node:crypto';

import type {
  CreateEmployeeBankAccountBody,
  EmployeeBankAccountDto,
  RevealedValueDto,
} from '@bos/contracts';
import { employeeBankAccounts, scoped } from '@bos/db';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, count, desc, eq, isNotNull, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { FieldCipher } from '../../platform/crypto/field-cipher';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { withTx, type DbTransaction, type TxOptions, type TxScope } from '../../platform/db/tx';
import { EmployeesCaller } from './employees.caller';
import {
  employeeBankAccountAad,
  employeeResource,
  normalizeEmployeeAccountNumber,
} from './employees.rules';
import { EmployeesService } from './employees.service';

/** A read: never writes an audited row, so it does not take the tenant's audit lock (tx.ts:30-37). */
const READ_TX: TxOptions = { audit: 'lazy' };

type BankAccountRow = typeof employeeBankAccounts.$inferSelect;

const employeeNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Employee not found' });
const accountNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Bank account not found' });

/** Never the ciphertext. */
function toBankDto(row: BankAccountRow): EmployeeBankAccountDto {
  return {
    id: row.id,
    bankName: row.bankName,
    branch: row.branch,
    accountName: row.accountName,
    last4: row.last4,
    isPrimary: row.isPrimary,
    status: row.status,
    purged: row.purgedAt !== null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The payout destination other units read (F16, F32): the open number, for their own checked use. */
export interface EmployeePayoutAccount {
  bankAccountId: string;
  bankName: string;
  branch: string | null;
  accountName: string;
  accountNumber: string;
  last4: string;
}

@Injectable()
export class EmployeeBankAccountsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly employees: EmployeesService,
  ) {}

  /** The active primary account with its open number, or null. No permission check and no audit. */
  async primaryAccountFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
  ): Promise<EmployeePayoutAccount | null> {
    const t = employeeBankAccounts;
    const [row] = await tx
      .select()
      .from(t)
      .where(
        scoped(scope).where(
          t,
          and(
            eq(t.employeeId, employeeId),
            eq(t.isPrimary, true),
            eq(t.status, 'active'),
            isNotNull(t.accountNumberEnc),
          ),
        ),
      );
    if (row === undefined || row.accountNumberEnc === null) return null;
    return {
      bankAccountId: row.id,
      bankName: row.bankName,
      branch: row.branch,
      accountName: row.accountName,
      accountNumber: this.cipher.decrypt(row.accountNumberEnc, employeeBankAccountAad(row.id)),
      last4: row.last4!,
    };
  }

  async listFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
  ): Promise<EmployeeBankAccountDto[]> {
    const t = employeeBankAccounts;
    const rows = await tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, eq(t.employeeId, employeeId)))
      .orderBy(desc(t.isPrimary), desc(t.createdAt), desc(t.id));
    return rows.map(toBankDto);
  }

  list(employeeId: string): Promise<EmployeeBankAccountDto[]> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await this.employees.findRow(tx, scope, employeeId, false);
        if (row === null || !can(principal, 'employee.bank.read', employeeResource(row)).allowed)
          throw employeeNotFound();
        return await this.listFor(tx, scope, employeeId);
      },
      READ_TX,
    );
  }

  /**
   * A new account becomes primary when HR asks, or when the employee has no active account at all (lead ruling
   * R-74): payouts never move to an account nobody chose. The old primary is cleared in an earlier statement than
   * the insert, because the one-primary index is not deferrable.
   */
  create(
    employeeId: string,
    body: CreateEmployeeBankAccountBody,
    idempotencyKey: string,
  ): Promise<EmployeeBankAccountDto> {
    const { number, last4 } = normalizeEmployeeAccountNumber(body.accountNumber);
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'employee_bank_account.create',
          key: idempotencyKey,
          // The fingerprint, never the number itself.
          body: {
            employeeId,
            organizationId: scope.organizationId,
            bankName: body.bankName,
            branch: body.branch ?? null,
            accountName: body.accountName,
            isPrimary: body.isPrimary,
            account: this.cipher.fingerprint(number),
          },
        },
        async () => {
          await this.employees.lockEmployee(tx, scope, employeeId);
          const t = employeeBankAccounts;
          const [active] = await tx
            .select({ n: count() })
            .from(t)
            .where(
              scoped(scope).where(t, and(eq(t.employeeId, employeeId), eq(t.status, 'active'))),
            );
          const primary = body.isPrimary || (active?.n ?? 0) === 0;
          if (primary) await this.clearPrimary(tx, scope, employeeId);
          const id = randomUUID();
          const [row] = await tx
            .insert(t)
            .values({
              id,
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              employeeId,
              bankName: body.bankName,
              branch: body.branch ?? null,
              accountName: body.accountName,
              accountNumberEnc: this.cipher.encrypt(number, employeeBankAccountAad(id)),
              last4,
              isPrimary: primary,
              createdBy: actor.id,
            })
            .returning();
          return { status: 201, response: toBankDto(row!) };
        },
      );
      return done.response;
    });
  }

  /** Retiring the primary promotes no other account: primaryAccountFor answers null until HR picks one. */
  retire(
    employeeId: string,
    accountId: string,
    expectedVersion: number,
  ): Promise<EmployeeBankAccountDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.employees.lockEmployee(tx, scope, employeeId);
      const account = await this.findAccount(tx, scope, employeeId, accountId);
      if (account.status === 'retired') return toBankDto(account);
      const now = new Date();
      const updated = await updateVersioned(tx, employeeBankAccounts, accountId, expectedVersion, {
        status: 'retired',
        retiredAt: now,
        isPrimary: false,
        updatedAt: now,
      });
      return toBankDto(updated);
    });
  }

  setPrimary(
    employeeId: string,
    accountId: string,
    expectedVersion: number,
  ): Promise<EmployeeBankAccountDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.employees.lockEmployee(tx, scope, employeeId);
      const account = await this.findAccount(tx, scope, employeeId, accountId);
      if (account.status === 'retired')
        throw new ConflictException({
          code: 'conflict',
          message: 'A retired account cannot be the primary account',
        });
      if (account.isPrimary) return toBankDto(account);
      await this.clearPrimary(tx, scope, employeeId);
      const updated = await updateVersioned(tx, employeeBankAccounts, accountId, expectedVersion, {
        isPrimary: true,
        updatedAt: new Date(),
      });
      return toBankDto(updated);
    });
  }

  /** The open number, for a caller whose bank grant reaches the record; one audit event per reveal. */
  reveal(employeeId: string, accountId: string): Promise<RevealedValueDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.employees.findRow(tx, scope, employeeId, false);
      if (row === null || !can(principal, 'employee.bank.read', employeeResource(row)).allowed)
        throw employeeNotFound();
      const account = await this.findAccount(tx, scope, employeeId, accountId);
      if (account.accountNumberEnc === null) throw accountNotFound();
      const value = this.cipher.decrypt(
        account.accountNumberEnc,
        employeeBankAccountAad(account.id),
      );
      await this.audit.record(tx, {
        action: 'employee.bank.revealed',
        entityType: 'employee_bank_accounts',
        entityId: account.id,
      });
      return { value };
    });
  }

  /** The account by id and employee in the entity; 404 when missing. */
  private async findAccount(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    accountId: string,
  ): Promise<BankAccountRow> {
    const t = employeeBankAccounts;
    const [account] = await tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, and(eq(t.id, accountId), eq(t.employeeId, employeeId))));
    if (account === undefined) throw accountNotFound();
    return account;
  }

  /** Clears the employee's active primary flag, if any. Call it after lockEmployee. */
  private async clearPrimary(tx: DbTransaction, scope: TxScope, employeeId: string): Promise<void> {
    const t = employeeBankAccounts;
    await tx
      .update(t)
      .set({ isPrimary: false, version: sql`${t.version} + 1`, updatedAt: new Date() })
      .where(
        scoped(scope).where(
          t,
          and(eq(t.employeeId, employeeId), eq(t.isPrimary, true), eq(t.status, 'active')),
        ),
      );
  }
}
