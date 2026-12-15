// Bank statement import (P7 unit F18): import profiles, CSV preview, import and discard.
import type {
  BankImportProfileDto,
  BankStatementDetailDto,
  BankStatementDto,
  BankStatementListQuery,
  ImportBankStatementBody,
  SaveBankImportProfileBody,
  VersionBody,
} from '@bos/contracts';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { BankStatementsCaller } from './bank-statements.caller';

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

  getProfile(_bankAccountId: string): Promise<BankImportProfileDto> {
    throw new Error('not implemented');
  }

  saveProfile(
    _bankAccountId: string,
    _body: SaveBankImportProfileBody,
    _key: string,
  ): Promise<BankImportProfileDto> {
    throw new Error('not implemented');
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
}
