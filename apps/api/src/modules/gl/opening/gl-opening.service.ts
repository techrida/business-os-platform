import type {
  CreateOpeningJournalBody,
  ManualJournalDetailDto,
  OpeningItemRow,
  OpeningItemImportDto,
  OpeningStatusDto,
} from '@bos/contracts';
import { HttpException, HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';
import { GlManualJournalsService } from '../manual-journals/gl-manual-journals.service';
import { GlOpeningCaller } from './gl-opening.caller';

export const GL_OPENING_ERROR_CODES = {
  opening_journal_exists: HttpStatus.CONFLICT,
  opening_import_has_errors: HttpStatus.CONFLICT,
  opening_import_expired: HttpStatus.CONFLICT,
  opening_inventory_account: HttpStatus.UNPROCESSABLE_ENTITY,
  opening_file_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type GlOpeningErrorCode = keyof typeof GL_OPENING_ERROR_CODES;

export class GlOpeningError extends HttpException {
  constructor(
    readonly code: GlOpeningErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, GL_OPENING_ERROR_CODES[code]);
  }
}

export const GL_OPENING_CLOCK = Symbol('GL_OPENING_CLOCK');

@Injectable()
export class GlOpeningService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlOpeningCaller,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly journals: GlManualJournalsService,
    @Optional() @Inject(GL_OPENING_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  status(): Promise<OpeningStatusDto> {
    throw new Error('not implemented');
  }

  createJournal(_body: CreateOpeningJournalBody, _key: string): Promise<ManualJournalDetailDto> {
    throw new Error('not implemented');
  }

  preview(_fileName: string, _csv: string): Promise<OpeningItemImportDto> {
    throw new Error('not implemented');
  }

  getImport(_id: string): Promise<OpeningItemImportDto> {
    throw new Error('not implemented');
  }

  commit(_id: string): Promise<OpeningItemImportDto> {
    throw new Error('not implemented');
  }

  private books(
    _tx: DbTransaction,
    _scope: TxScope,
  ): Promise<{ state: 'setup' | 'trial' | 'live'; booksStartDate: string | null }> {
    throw new Error('not implemented');
  }

  private requireStart(_tx: DbTransaction, _scope: TxScope): Promise<string> {
    throw new Error('not implemented');
  }

  private liveOpeningJournalId(_tx: DbTransaction, _scope: TxScope): Promise<string | null> {
    throw new Error('not implemented');
  }

  private committedKeys(_tx: DbTransaction, _scope: TxScope): Promise<Set<string>> {
    throw new Error('not implemented');
  }

  private carryExisting(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _booksStartDate: string,
    _openingDate: string,
  ): Promise<number> {
    throw new Error('not implemented');
  }

  private startTotals(
    _tx: DbTransaction,
    _scope: TxScope,
    _booksStartDate: string,
  ): Promise<{
    receivablesNpr: string;
    payablesNpr: string;
    customerAdvancesNpr: string;
    vendorAdvancesNpr: string;
    controlDifferenceArNpr: string;
    controlDifferenceApNpr: string;
  }> {
    throw new Error('not implemented');
  }

  private preStartItems(
    _tx: DbTransaction,
    _scope: TxScope,
    _booksStartDate: string,
  ): Promise<OpenItemRow[]> {
    throw new Error('not implemented');
  }

  private allocatedBeforeStart(
    _tx: DbTransaction,
    _scope: TxScope,
    _items: readonly OpenItemRow[],
    _booksStartDate: string,
  ): Promise<Map<string, string>> {
    throw new Error('not implemented');
  }
}
