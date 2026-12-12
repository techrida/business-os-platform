// Loaders turn an as-built (schema_version 1) posting event into the v2 shape the poster posts (P7 unit F06;
// names/finance/api.md section 3). F07 registers one loader per as-built event type in its module's onModuleInit.
import { AS_BUILT_POSTING_EVENT_TYPES, type PostingEventV2 } from '@bos/contracts';
import { Injectable } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';

const AS_BUILT: ReadonlySet<string> = new Set(AS_BUILT_POSTING_EVENT_TYPES);

export interface PostingLoader {
  /** As-built names it serves (schema_version 1). */
  eventTypes: readonly string[];
  /** null: the source row is gone (SOURCE_MISSING). */
  load(tx: DbTransaction, scope: TxScope, event: PostingEventRow): Promise<PostingEventV2 | null>;
  /**
   * The loader's business date as SQL, for the sweep's filters, order and counts, so they agree with the date
   * `load` returns. Written over the posting-event alias `pe` (join the source by `pe.source_id`) and every source
   * read inside it is filtered by the given tenant and organization. NULL when the source row is gone.
   */
  accountingDateSql?(scope: TxScope): SQL;
}

@Injectable()
export class PostingLoaderRegistry {
  private readonly byType = new Map<string, PostingLoader>();

  register(loader: PostingLoader): void {
    for (const t of loader.eventTypes) {
      if (!AS_BUILT.has(t))
        throw new Error(`posting loader for "${t}": not an as-built event type`);
      if (this.byType.has(t)) throw new Error(`posting loader for "${t}" is already registered`);
    }
    for (const t of loader.eventTypes) this.byType.set(t, loader);
  }

  loaderFor(eventType: string): PostingLoader | undefined {
    return this.byType.get(eventType);
  }
}
