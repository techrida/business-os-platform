// The journal a posting event would get, without writing anything (P7 unit F06). The rules screen (F34), the submit
// check of a rule set and other lanes' tests use it.
import type { PostingEventV2, PostingExceptionCode } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { READ_ONLY, systemActor, type TxScope } from '../../../platform/db/tx';
import { JournalBuilder, readBooks } from './journal-builder';

export interface PreviewLine {
  lineNo: number;
  accountId: string;
  accountCode: string;
  accountName: string;
  side: 'debit' | 'credit';
  amountNpr: string;
  componentKey: string | null;
}

export type PostingPreview =
  | { ok: true; lines: PreviewLine[]; totalNpr: string }
  | { ok: false; code: PostingExceptionCode; detail: Record<string, unknown> };

@Injectable()
export class PostingPreviewService {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly builder: JournalBuilder,
  ) {}

  /** Nothing is written; no period or number check. */
  previewPosting(
    scope: TxScope,
    event: PostingEventV2,
    options?: { ruleSetId?: string },
  ): Promise<PostingPreview> {
    return this.tenants.runInTenant(
      scope,
      systemActor('gl-preview'),
      (tx) => this.previewInTx(tx, scope, event, options),
      READ_ONLY,
    );
  }

  /** previewPosting inside the caller's transaction (the rule set submit check). */
  async previewInTx(
    tx: DbTransaction,
    scope: TxScope,
    event: PostingEventV2,
    options?: { ruleSetId?: string },
  ): Promise<PostingPreview> {
    const books = await readBooks(tx, scope);
    const built = await this.builder.build(
      tx,
      scope,
      books,
      null,
      event,
      event.accountingDate,
      options,
    );
    if ('nothingToPost' in built) return { ok: true, lines: [], totalNpr: '0.00' };
    if (!built.ok) return { ok: false, code: built.code, detail: built.detail };
    return {
      ok: true,
      lines: built.lines.map((l, i) => ({
        lineNo: i + 1,
        accountId: l.glAccountId,
        accountCode: l.accountCode,
        accountName: l.accountName,
        side: l.side,
        amountNpr: l.amountNpr,
        componentKey: l.componentKey,
      })),
      totalNpr: built.totalNpr,
    };
  }
}
