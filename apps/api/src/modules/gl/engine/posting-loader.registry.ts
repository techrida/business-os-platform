// Loaders turn an as-built (schema_version 1) posting event into the v2 shape the poster posts (P7 unit F06;
// names/finance/api.md section 3). F07 registers one loader per as-built event type in its module's onModuleInit.
import type { PostingEventV2 } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';

export interface PostingLoader {
  /** As-built names it serves (schema_version 1). */
  eventTypes: readonly string[];
  /** null: the source row is gone (SOURCE_MISSING). */
  load(tx: DbTransaction, scope: TxScope, event: PostingEventRow): Promise<PostingEventV2 | null>;
}

@Injectable()
export class PostingLoaderRegistry {
  register(_loader: PostingLoader): void {
    throw new Error('not implemented');
  }

  loaderFor(_eventType: string): PostingLoader | undefined {
    throw new Error('not implemented');
  }
}
