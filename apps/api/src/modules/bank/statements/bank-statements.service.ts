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

  list(_query: BankStatementListQuery): Promise<{ rows: BankStatementDto[]; total: number }> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<BankStatementDetailDto> {
    throw new Error('not implemented');
  }

  preview(
    _bankAccountId: string,
    _filename: string,
    _csv: string,
  ): Promise<BankStatementDetailDto> {
    throw new Error('not implemented');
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

  import(
    _id: string,
    _body: ImportBankStatementBody,
    _key: string,
  ): Promise<BankStatementDetailDto> {
    throw new Error('not implemented');
  }

  discard(_id: string, _body: VersionBody, _key: string): Promise<BankStatementDetailDto> {
    throw new Error('not implemented');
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
