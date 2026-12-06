// Builds the journal of one posting event from the rule set in force, without writing (P7 unit F06). Shared by the
// poster (GlPosterService) and the preview (PostingPreviewService); F08's rebuild uses it too.
import type { GlSide, PostingEventV2 } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import type { EngineFailure } from './rule-evaluator';

export interface BooksView {
  state: 'setup' | 'trial' | 'live';
  generation: number;
  booksStartDate: string | null;
  toleranceNpr: string;
}

export interface BuiltLine {
  glAccountId: string;
  accountCode: string;
  accountName: string;
  isControl: boolean;
  isExample: boolean;
  side: GlSide;
  amountNpr: string;
  amount: string;
  componentKey: string | null;
  memo: string | null;
  dims: {
    customerPartyId?: string;
    vendorPartyId?: string;
    employeeId?: string;
    projectId?: string;
    costCenterId?: string;
    departmentId?: string;
    taxCodeId?: string;
    withholdingCodeId?: string;
    bankAccountId?: string;
    cashAccountId?: string;
    assetId?: string;
    openItemId?: string;
  };
}

export type BuiltJournal =
  | {
      ok: true;
      journalType: 'system' | 'reversal';
      reversesJournalId: string | null;
      ruleSetId: string | null;
      ruleSetIsExample: boolean;
      lines: BuiltLine[];
      totalNpr: string;
    }
  | { ok: true; nothingToPost: true }
  | EngineFailure;

/** The entity's books; no row reads as setup, generation 0, tolerance 0.05. */
export function readBooks(_tx: DbTransaction, _scope: TxScope): Promise<BooksView> {
  throw new Error('not implemented');
}

@Injectable()
export class JournalBuilder {
  build(
    _tx: DbTransaction,
    _scope: TxScope,
    _books: BooksView,
    _row: PostingEventRow | null,
    _event: PostingEventV2,
    _accountingDate: string,
    _options?: { ruleSetId?: string },
  ): Promise<BuiltJournal> {
    throw new Error('not implemented');
  }
}
