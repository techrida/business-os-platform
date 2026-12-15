// Bank statement import (P7 unit F18): import profiles, CSV preview, import and discard.
import type {
  BankColumnMap,
  BankImportDateFormat,
  BankImportProfileDto,
  BankStatementDetailDto,
  BankStatementDto,
  BankStatementLineDto,
  BankStatementListQuery,
  BankStatementPreviewRow,
  ImportBankStatementBody,
  SaveBankImportProfileBody,
  VersionBody,
} from '@bos/contracts';
import {
  bankImportProfiles,
  bankStatementLines,
  bankStatements,
  companyBankAccounts,
  scoped,
} from '@bos/db';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { BankStatementsCaller } from './bank-statements.caller';
import {
  BANK_IMPORT_PROFILE_AUDIT_ENTITY,
  BANK_STATEMENT_AUDIT_ENTITY,
  BANK_STATEMENT_OWNER_TYPE,
} from './bank-statement.constants';
import {
  balanceProblem,
  parseStatement,
  StatementFileError,
  type StatementProfile,
} from './statement-parser';

export const BANK_STATEMENT_ERROR_CODES = {
  STATEMENT_PROFILE_MISSING: HttpStatus.CONFLICT,
  STATEMENT_EXPIRED: HttpStatus.CONFLICT,
  STATEMENT_HAS_ERRORS: HttpStatus.CONFLICT,
  STATEMENT_BALANCE_MISMATCH: HttpStatus.CONFLICT,
  STATEMENT_FILE_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type BankStatementErrorCode = keyof typeof BANK_STATEMENT_ERROR_CODES;
export class BankStatementError extends HttpException {
  constructor(
    readonly code: BankStatementErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, BANK_STATEMENT_ERROR_CODES[code]);
  }
}

type StatementRow = typeof bankStatements.$inferSelect;
type LineRow = typeof bankStatementLines.$inferSelect;
type ProfileRow = typeof bankImportProfiles.$inferSelect;

function statementDto(row: StatementRow): BankStatementDto {
  return {
    id: row.id,
    bankAccountId: row.bankAccountId,
    fromDate: row.fromDate,
    toDate: row.toDate,
    openingBalance: row.openingBalance,
    closingBalance: row.closingBalance,
    documentId: row.documentId,
    fileName: row.fileName,
    status: row.status,
    rowCount: row.rowCount,
    duplicateCount: row.duplicateCount,
    createdBy: row.createdBy,
    importedBy: row.importedBy,
    importedAt: row.importedAt === null ? null : row.importedAt.toISOString(),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function lineDto(row: LineRow): BankStatementLineDto {
  return {
    id: row.id,
    statementId: row.statementId,
    bankAccountId: row.bankAccountId,
    lineNo: row.lineNo,
    txnDate: row.txnDate,
    valueDate: row.valueDate,
    description: row.description,
    reference: row.reference,
    debit: row.debit,
    credit: row.credit,
    balance: row.balance,
    dedupeHash: row.dedupeHash,
    matchState: row.matchState,
    excludedReason: row.excludedReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function profileDto(row: ProfileRow): BankImportProfileDto {
  return {
    id: row.id,
    bankAccountId: row.bankAccountId,
    columnMap: row.columnMap as BankColumnMap,
    dateFormat: row.dateFormat,
    amountStyle: row.amountStyle,
    headerRows: row.headerRows,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function profileOf(row: ProfileRow): StatementProfile {
  return {
    columnMap: row.columnMap as BankColumnMap,
    dateFormat: row.dateFormat as BankImportDateFormat,
    amountStyle: row.amountStyle,
    headerRows: row.headerRows,
  };
}

@Injectable()
export class BankStatementsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: BankStatementsCaller,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
  ) {}

  list(query: BankStatementListQuery): Promise<{ rows: BankStatementDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const join = and(
          eq(companyBankAccounts.tenantId, bankStatements.tenantId),
          eq(companyBankAccounts.organizationId, bankStatements.organizationId),
          eq(companyBankAccounts.id, bankStatements.bankAccountId),
        );
        const conditions = [scoped(scope).where(bankStatements)];
        if (query.bankAccountId !== undefined)
          conditions.push(eq(bankStatements.bankAccountId, query.bankAccountId));
        if (query.status !== undefined) conditions.push(eq(bankStatements.status, query.status));
        if (!(principal !== undefined && can(principal, 'payroll.payout.read').allowed)) {
          conditions.push(eq(companyBankAccounts.isPayrollAccount, false));
        }
        const where = and(...conditions);
        const rows = await tx
          .select({ statement: bankStatements })
          .from(bankStatements)
          .leftJoin(companyBankAccounts, join)
          .where(where)
          .orderBy(desc(bankStatements.createdAt), desc(bankStatements.id))
          .limit(query.limit)
          .offset(query.offset);
        const [counted] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(bankStatements)
          .leftJoin(companyBankAccounts, join)
          .where(where);
        return { rows: rows.map((row) => statementDto(row.statement)), total: counted?.total ?? 0 };
      },
      READ_ONLY,
    );
  }

  get(id: string): Promise<BankStatementDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await this.statementRow(tx, scope, id);
        if (row === undefined) {
          throw new NotFoundException({ code: 'not_found', message: 'Statement not found' });
        }
        const account = await this.account(tx, scope, row.bankAccountId);
        this.assertPayrollAccess(principal, account);
        return this.detail(tx, scope, row);
      },
      READ_ONLY,
    );
  }

  async preview(
    bankAccountId: string,
    filename: string,
    csv: string,
  ): Promise<BankStatementDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    const profileRow = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const account = await this.account(tx, scope, bankAccountId);
        if (account.status !== 'active') {
          throw new NotFoundException({ code: 'not_found', message: 'Bank account not found' });
        }
        this.assertPayrollAccess(principal, account, 'Bank account not found');
        const profile = await this.profileRow(tx, scope, bankAccountId);
        if (profile === undefined) {
          throw new BankStatementError(
            'STATEMENT_PROFILE_MISSING',
            'Set up the statement columns of this bank account first',
          );
        }
        return profile;
      },
      READ_ONLY,
    );

    let parsed;
    try {
      parsed = parseStatement(csv, profileOf(profileRow));
    } catch (error) {
      if (error instanceof StatementFileError) {
        throw new BankStatementError('STATEMENT_FILE_INVALID', error.message);
      }
      throw error;
    }

    const known = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await this.knownHashes(
          tx,
          scope,
          bankAccountId,
          parsed.rows.filter((row) => row.status === 'new').map((row) => row.dedupeHash),
        ),
      READ_ONLY,
    );
    const rows: BankStatementPreviewRow[] = parsed.rows.map((row) =>
      row.status === 'new' && known.has(row.dedupeHash) ? { ...row, status: 'duplicate' } : row,
    );
    const duplicateCount = rows.filter((row) => row.status === 'duplicate').length;
    const errorCount = rows.filter((row) => row.status === 'error').length;

    const { documentId } = await this.documents.createAndReceiveUpload(
      { ownerType: BANK_STATEMENT_OWNER_TYPE, ownerId: bankAccountId },
      { filename, declaredMime: 'text/csv', bytes: Buffer.from(csv, 'utf8') },
      { scope, actor },
    );

    return withTx(this.db, scope, actor, async (tx) => {
      const [inserted] = await tx
        .insert(bankStatements)
        .values({
          ...scope,
          bankAccountId,
          fromDate: parsed.fromDate,
          toDate: parsed.toDate,
          openingBalance: parsed.openingBalance,
          closingBalance: parsed.closingBalance,
          documentId,
          fileName: filename,
          status: 'previewed',
          rowCount: rows.length,
          duplicateCount,
          rows,
          createdBy: actor.id,
        })
        .returning();
      if (inserted === undefined) throw new Error('statement insert returned no row');
      await this.audit.record(tx, {
        action: 'bank.statement.previewed',
        entityType: BANK_STATEMENT_AUDIT_ENTITY,
        entityId: inserted.id,
        after: {
          status: 'previewed',
          bankAccountId,
          rowCount: rows.length,
          duplicateCount,
          errorCount,
        },
      });
      return this.detail(tx, scope, inserted);
    });
  }

  getProfile(bankAccountId: string): Promise<BankImportProfileDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.account(tx, scope, bankAccountId);
        const profile = await this.profileRow(tx, scope, bankAccountId);
        if (profile === undefined) {
          throw new NotFoundException({
            code: 'not_found',
            message: 'Statement columns not set up',
          });
        }
        return profileDto(profile);
      },
      READ_ONLY,
    );
  }

  saveProfile(
    bankAccountId: string,
    body: SaveBankImportProfileBody,
    key: string,
  ): Promise<BankImportProfileDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'bank.import_profile.save',
          key,
          body: { id: bankAccountId, body, organizationId: scope.organizationId },
        },
        async () => {
          const account = await this.account(tx, scope, bankAccountId);
          if (account.status === 'retired') {
            throw new NotFoundException({ code: 'not_found', message: 'Bank account not found' });
          }
          const now = new Date();
          const [row] = await tx
            .insert(bankImportProfiles)
            .values({
              ...scope,
              bankAccountId,
              columnMap: body.columnMap,
              dateFormat: body.dateFormat,
              amountStyle: body.amountStyle,
              headerRows: body.headerRows,
            })
            .onConflictDoUpdate({
              target: [
                bankImportProfiles.tenantId,
                bankImportProfiles.organizationId,
                bankImportProfiles.bankAccountId,
              ],
              set: {
                columnMap: body.columnMap,
                dateFormat: body.dateFormat,
                amountStyle: body.amountStyle,
                headerRows: body.headerRows,
                version: sql`${bankImportProfiles.version} + 1`,
                updatedAt: now,
              },
            })
            .returning();
          await this.audit.record(tx, {
            action: 'bank.import_profile.saved',
            entityType: BANK_IMPORT_PROFILE_AUDIT_ENTITY,
            entityId: row!.id,
            after: {
              bankAccountId,
              dateFormat: body.dateFormat,
              amountStyle: body.amountStyle,
              headerRows: body.headerRows,
            },
          });
          return { status: 200, response: profileDto(row!) };
        },
      );
      return done.response;
    });
  }

  import(id: string, body: ImportBankStatementBody, key: string): Promise<BankStatementDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'bank.statement.import',
          key,
          body: { id, body, organizationId: scope.organizationId },
        },
        async () => {
          const row = await this.lockStatement(tx, scope, id);
          if (row === undefined) {
            throw new NotFoundException({ code: 'not_found', message: 'Statement not found' });
          }
          const account = await this.account(tx, scope, row.bankAccountId);
          this.assertPayrollAccess(principal, account);
          if (row.version !== body.expectedVersion) {
            throw new ConflictException({
              code: 'conflict',
              message: 'This statement changed since you opened it',
            });
          }
          if (row.status === 'expired') {
            throw new BankStatementError(
              'STATEMENT_EXPIRED',
              'This preview has expired; upload the statement again',
            );
          }
          if (row.status !== 'previewed') {
            throw new ConflictException({
              code: 'invalid_transition',
              message: `A ${row.status} statement cannot be imported`,
            });
          }

          const versions = await this.documents.listForOwner(
            scope,
            BANK_STATEMENT_OWNER_TYPE,
            row.bankAccountId,
            tx,
          );
          const newest = versions
            .filter(
              (version) => version.documentId === row.documentId && version.status !== 'rejected',
            )
            .sort((a, b) => b.version - a.version)[0];
          if (
            newest === undefined ||
            newest.status === 'infected' ||
            newest.status === 'scan_failed'
          ) {
            throw new BankStatementError(
              'STATEMENT_FILE_INVALID',
              'The file failed the virus check. Upload a clean copy.',
            );
          }
          if (newest.status !== 'clean') {
            throw new BankStatementError(
              'STATEMENT_FILE_INVALID',
              'The file is still being checked for viruses. Try again in a minute.',
            );
          }

          const rows = row.rows as BankStatementPreviewRow[];
          const errorCount = rows.filter((previewRow) => previewRow.status === 'error').length;
          if (errorCount > 0) {
            throw new BankStatementError(
              'STATEMENT_HAS_ERRORS',
              'Fix the rows with errors before you import',
              { errorCount },
            );
          }
          const opening = body.openingBalance ?? row.openingBalance;
          const closing = body.closingBalance ?? row.closingBalance;
          const problem = balanceProblem(rows, opening, closing);
          if (problem !== null) {
            throw new BankStatementError(
              'STATEMENT_BALANCE_MISMATCH',
              'The statement balances do not add up',
              { ...problem },
            );
          }

          const newRows = rows.filter((previewRow) => previewRow.status === 'new');
          const known = await this.knownHashes(
            tx,
            scope,
            row.bankAccountId,
            newRows.map((previewRow) => previewRow.dedupeHash),
          );
          const toInsert = newRows.filter((previewRow) => !known.has(previewRow.dedupeHash));
          let inserted = 0;
          if (toInsert.length > 0) {
            const written = await tx
              .insert(bankStatementLines)
              .values(
                toInsert.map((previewRow) => ({
                  ...scope,
                  statementId: row.id,
                  bankAccountId: row.bankAccountId,
                  lineNo: previewRow.line,
                  txnDate: previewRow.txnDate!,
                  valueDate: previewRow.valueDate,
                  description: previewRow.description,
                  reference: previewRow.reference,
                  debit: previewRow.debit,
                  credit: previewRow.credit,
                  balance: previewRow.balance,
                  dedupeHash: previewRow.dedupeHash,
                })),
              )
              .onConflictDoNothing({
                target: [
                  bankStatementLines.tenantId,
                  bankStatementLines.organizationId,
                  bankStatementLines.bankAccountId,
                  bankStatementLines.dedupeHash,
                ],
              })
              .returning({ id: bankStatementLines.id });
            inserted = written.length;
          }

          const now = new Date();
          const duplicateCount = rows.length - inserted;
          const [updated] = await tx
            .update(bankStatements)
            .set({
              status: 'imported',
              importedBy: actor.id,
              importedAt: now,
              openingBalance: opening,
              closingBalance: closing,
              duplicateCount,
              rows: [],
              version: sql`${bankStatements.version} + 1`,
              updatedAt: now,
            })
            .where(scoped(scope).where(bankStatements, eq(bankStatements.id, row.id)))
            .returning();
          if (updated === undefined) throw new Error('statement update returned no row');
          await this.audit.record(tx, {
            action: 'bank.statement.imported',
            entityType: BANK_STATEMENT_AUDIT_ENTITY,
            entityId: row.id,
            after: { status: 'imported', inserted, duplicateCount },
          });
          return { status: 200, response: await this.detail(tx, scope, updated) };
        },
      );
      return done.response;
    });
  }

  discard(id: string, body: VersionBody, key: string): Promise<BankStatementDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'bank.statement.discard',
          key,
          body: { id, body, organizationId: scope.organizationId },
        },
        async () => {
          const row = await this.lockStatement(tx, scope, id);
          if (row === undefined) {
            throw new NotFoundException({ code: 'not_found', message: 'Statement not found' });
          }
          const account = await this.account(tx, scope, row.bankAccountId);
          this.assertPayrollAccess(principal, account);
          if (row.version !== body.expectedVersion) {
            throw new ConflictException({
              code: 'conflict',
              message: 'This statement changed since you opened it',
            });
          }
          if (row.status !== 'previewed') {
            throw new ConflictException({
              code: 'invalid_transition',
              message: `A ${row.status} statement cannot be discarded`,
            });
          }
          const now = new Date();
          const [updated] = await tx
            .update(bankStatements)
            .set({
              status: 'discarded',
              rows: [],
              version: sql`${bankStatements.version} + 1`,
              updatedAt: now,
            })
            .where(scoped(scope).where(bankStatements, eq(bankStatements.id, row.id)))
            .returning();
          if (updated === undefined) throw new Error('statement update returned no row');
          await this.audit.record(tx, {
            action: 'bank.statement.discarded',
            entityType: BANK_STATEMENT_AUDIT_ENTITY,
            entityId: row.id,
            after: { status: 'discarded' },
          });
          return { status: 200, response: await this.detail(tx, scope, updated) };
        },
      );
      return done.response;
    });
  }

  private assertPayrollAccess(
    principal: Principal | undefined,
    account: { isPayrollAccount: boolean },
    message = 'Statement not found',
  ): void {
    if (
      account.isPayrollAccount &&
      !(principal !== undefined && can(principal, 'payroll.payout.read').allowed)
    ) {
      throw new NotFoundException({ code: 'not_found', message });
    }
  }

  private async statementRow(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<StatementRow | undefined> {
    const [row] = await tx
      .select()
      .from(bankStatements)
      .where(scoped(scope).where(bankStatements, eq(bankStatements.id, id)))
      .limit(1);
    return row;
  }

  private async lockStatement(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<StatementRow | undefined> {
    const [row] = await tx
      .select()
      .from(bankStatements)
      .where(scoped(scope).where(bankStatements, eq(bankStatements.id, id)))
      .for('update');
    return row;
  }

  private async detail(
    tx: DbTransaction,
    scope: TxScope,
    row: StatementRow,
  ): Promise<BankStatementDetailDto> {
    const previewRows = row.status === 'previewed' ? (row.rows as BankStatementPreviewRow[]) : [];
    if (row.status !== 'imported') {
      return {
        ...statementDto(row),
        rows: previewRows,
        lines: [],
        errorCount: previewRows.filter((previewRow) => previewRow.status === 'error').length,
      };
    }
    const lineRows = await tx
      .select()
      .from(bankStatementLines)
      .where(scoped(scope).where(bankStatementLines, eq(bankStatementLines.statementId, row.id)))
      .orderBy(asc(bankStatementLines.lineNo), asc(bankStatementLines.id));
    return {
      ...statementDto(row),
      rows: [],
      lines: lineRows.map(lineDto),
      errorCount: 0,
    };
  }

  private async knownHashes(
    tx: DbTransaction,
    scope: TxScope,
    bankAccountId: string,
    hashes: readonly string[],
  ): Promise<Set<string>> {
    const known = new Set<string>();
    const unique = [...new Set(hashes)];
    for (let i = 0; i < unique.length; i += 1000) {
      const chunk = unique.slice(i, i + 1000);
      const rows = await tx
        .select({ dedupeHash: bankStatementLines.dedupeHash })
        .from(bankStatementLines)
        .where(
          scoped(scope).where(
            bankStatementLines,
            and(
              eq(bankStatementLines.bankAccountId, bankAccountId),
              inArray(bankStatementLines.dedupeHash, chunk),
            ),
          ),
        );
      for (const row of rows) known.add(row.dedupeHash);
    }
    return known;
  }

  private async account(tx: DbTransaction, scope: TxScope, id: string) {
    const [row] = await tx
      .select({
        id: companyBankAccounts.id,
        status: companyBankAccounts.status,
        currency: companyBankAccounts.currency,
        isPayrollAccount: companyBankAccounts.isPayrollAccount,
      })
      .from(companyBankAccounts)
      .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, id)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'Bank account not found' });
    }
    return row;
  }

  private async profileRow(
    tx: DbTransaction,
    scope: TxScope,
    bankAccountId: string,
  ): Promise<ProfileRow | undefined> {
    const [row] = await tx
      .select()
      .from(bankImportProfiles)
      .where(
        scoped(scope).where(
          bankImportProfiles,
          eq(bankImportProfiles.bankAccountId, bankAccountId),
        ),
      )
      .limit(1);
    return row;
  }
}
