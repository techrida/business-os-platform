// AgingService (C19): the receivables aging of the acting entity, as of a Kathmandu day, grouped by customer, project
// or currency, narrowed by customer, currency and search, one page at a time. Reads only.
import type { ArAgingQuery, ArAgingReport } from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { RECEIVABLES_CLOCK } from '../receivables.service';

export interface AgingPage {
  /** One page of rows; totals cover every row that matches the filters, not just this page. */
  report: ArAgingReport;
  /** Rows on all pages. */
  total: number;
}

@Injectable()
export class AgingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    @Optional()
    @Inject(RECEIVABLES_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async report(_scope: TxScope, _query: ArAgingQuery): Promise<AgingPage> {
    void this.db;
    void this.authz;
    void this.clock;
    throw new Error('not implemented');
  }
}
