// AgingService (C19): the receivables aging of the acting entity, as of a Kathmandu day, grouped by customer, project
// or currency, narrowed by customer, currency and search, one page at a time. Reads only; the acting entity scopes
// both reads, so another entity's rows never appear.
import { type ArAgingQuery, type ArAgingReport, MIN_SEARCH_LENGTH } from '@bos/contracts';
import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';

import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withTx, type Actor, type TxScope, READ_ONLY } from '../../../platform/db/tx';
import { agingReport, kathmanduDay } from '../receivables.rules';
import { RECEIVABLES_CLOCK } from '../receivables.service';
import { readAgingItems, readAgingPromises } from './aging-query';

export interface AgingPage {
  /** One page of rows; totals cover every row that matches the filters, not just this page. */
  report: ArAgingReport;
  /** Rows on all pages. */
  total: number;
}

/** A system read actor for the read-only transaction (withTx needs one; nothing is written). */
const READ_ACTOR: Actor = {
  kind: 'system',
  id: 'system:receivables-read',
  correlationId: 'receivables-read',
};

@Injectable()
export class AgingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    @Optional()
    @Inject(RECEIVABLES_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** One page of the aging as of `query.asOf` (default the Kathmandu today). 400 `as_of_in_future` for a later day. */
  async report(scope: TxScope, query: ArAgingQuery): Promise<AgingPage> {
    this.authz.assert('ar.read', {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    });
    const today = kathmanduDay(this.clock());
    const asOf = query.asOf ?? today;
    if (asOf > today) {
      throw new BadRequestException({
        code: 'as_of_in_future',
        message: 'The as-of date cannot be after today.',
        details: { asOf, today },
      });
    }
    const search =
      query.q !== undefined && query.q.length >= MIN_SEARCH_LENGTH ? query.q : undefined;
    const { items, promises } = await withTx(
      this.db,
      scope,
      READ_ACTOR,
      async (tx) => {
        const items = await readAgingItems(tx, scope, {
          asOf,
          isToday: asOf === today,
          ...(query.customer === undefined ? {} : { customerId: query.customer }),
          ...(query.currency === undefined ? {} : { currency: query.currency }),
          ...(search === undefined ? {} : { search }),
        });
        const promises = await readAgingPromises(tx, scope);
        return { items, promises };
      },
      READ_ONLY,
    );
    const full = agingReport(items, asOf, promises, query.groupBy);
    const start = (query.page - 1) * query.limit;
    return {
      report: { ...full, rows: full.rows.slice(start, start + query.limit) },
      total: full.rows.length,
    };
  }
}
