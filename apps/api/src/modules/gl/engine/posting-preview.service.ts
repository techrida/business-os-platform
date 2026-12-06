// The journal a posting event would get, without writing anything (P7 unit F06). The rules screen (F34), the submit
// check of a rule set and other lanes' tests use it.
import type { PostingEventV2, PostingExceptionCode } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import { TenantRunner } from '../../../platform/db/tenant-run';
import type { TxScope } from '../../../platform/db/tx';
import { JournalBuilder } from './journal-builder';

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

  previewPosting(
    _scope: TxScope,
    _event: PostingEventV2,
    _options?: { ruleSetId?: string },
  ): Promise<PostingPreview> {
    throw new Error('not implemented');
  }
}
