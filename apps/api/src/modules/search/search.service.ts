// The global search (NFR-3.8a, unit C06): one statement searches every record type the caller may read.
import type { SearchQuery, SearchResult } from '@bos/contracts';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { SearchCaller } from './search.caller';
import type { SearchProvider } from './search-provider';
import { groupHits, parseTypes, type SearchRow } from './search.rules';

const TYPE_KEY = /^[a-z][a-z0-9_]{1,39}$/;

@Injectable()
export class SearchService {
  private readonly providers: SearchProvider[] = [];

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: SearchCaller,
  ) {}

  registerProvider(provider: SearchProvider): void {
    if (!TYPE_KEY.test(provider.type)) {
      throw new Error(`search type ${provider.type} is not snake_case`);
    }
    if (this.providers.some((p) => p.type === provider.type)) {
      throw new Error(`search type ${provider.type} registered twice`);
    }
    this.providers.push(provider);
  }

  /**
   * One UNION ALL statement over every provider the caller may read, each branch cut to `limit` by rank. It runs in a
   * read-only withTx so row-level security sees the tenant; every provider's reach names the tenant as well.
   */
  async search(query: SearchQuery): Promise<SearchResult> {
    const { scope, actor, principal } = this.caller.current();
    if (principal.orgKind !== 'staff') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
    const wanted = parseTypes(query.types);
    const allowed = this.providers.filter(
      (p) =>
        (wanted === undefined || wanted.includes(p.type)) &&
        principal.status === 'active' &&
        principal.grants.has(p.permission),
    );
    if (allowed.length === 0) return { q: query.q, groups: [] };
    const statement = sql.join(
      allowed.map(
        (p) =>
          sql`(SELECT * FROM (${p.fragment(query.q, principal)}) AS ${sql.identifier(`s_${p.type}`)} ORDER BY "rank" DESC, "title" ASC, "id" ASC LIMIT ${query.limit})`,
      ),
      sql` UNION ALL `,
    );
    const { rows } = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => await tx.execute<SearchRow>(statement),
      READ_ONLY,
    );
    return { q: query.q, groups: groupHits(rows, allowed, query.q) };
  }
}
