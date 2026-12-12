// Loaders turn an as-built (schema_version 1) posting event into the v2 shape the poster posts (P7 unit F06;
// names/finance/api.md section 3). F07 registers one loader per as-built event type in its module's onModuleInit.
import { AS_BUILT_POSTING_EVENT_TYPES, type PostingEventV2 } from '@bos/contracts';
import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';

const AS_BUILT: ReadonlySet<string> = new Set(AS_BUILT_POSTING_EVENT_TYPES);

/** The original fallback: the day an event row was created, in Kathmandu. */
const CREATED_DAY = sql`(pe.created_at AT TIME ZONE 'Asia/Kathmandu')::date`;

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

  /**
   * One SQL expression over the posting-event alias `pe` for the business date a loader would return, so the
   * sweep's filters, order and counts agree with `load`. The stored `accounting_date` wins. A schema-version-1
   * event of a loader that supplies `accountingDateSql` uses that source read, itself falling back to the
   * creation day when the source row is gone (so SOURCE_MISSING survives). Everything else keeps the original
   * Kathmandu creation day.
   */
  accountingDateSql(scope: TxScope): SQL {
    const sources: SQL[] = [];
    for (const [eventType, loader] of this.byType) {
      if (loader.accountingDateSql === undefined) continue;
      const source = loader.accountingDateSql(scope);
      sources.push(sql`WHEN ${eventType} THEN coalesce(${source}, ${CREATED_DAY})`);
    }
    const bySource =
      sources.length === 0
        ? CREATED_DAY
        : sql`CASE pe.event ${sql.join(sources, sql` `)} ELSE ${CREATED_DAY} END`;
    const fallback =
      sources.length === 0
        ? CREATED_DAY
        : sql`CASE WHEN pe.schema_version = 1 THEN (${bySource}) ELSE ${CREATED_DAY} END`;
    return sql`coalesce(pe.accounting_date, ${fallback})`;
  }
}
