// Runs queued outbound calls for one tenant: reclaim stale claims, claim due calls, run each between transactions,
// record the result, and tell the Founder and the operator when calls die.
import type { INTEGRATION_CALL_STATUSES } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AlertsService } from '../alerts/alerts.service';
import { DB, type Db } from '../db/db.module';
import type { TxScope } from '../db/tx';
import { NotifyService } from '../notify/notify.service';
import { AdapterRegistry } from './adapter-registry';
import { IntegrationSecrets } from './integration-secrets';

export const INTEGRATIONS_CLOCK = Symbol('INTEGRATIONS_CLOCK');

export interface CallRunResult {
  claimed: number;
  succeeded: number;
  retried: number;
  dead: number;
  /** Calls per status in this tenant after the run, for the gauge. */
  counts: Record<(typeof INTEGRATION_CALL_STATUSES)[number], number>;
}

@Injectable()
export class IntegrationCallRunner {
  private readonly clock: () => Date;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: AdapterRegistry,
    private readonly secrets: IntegrationSecrets,
    private readonly notify: NotifyService,
    private readonly alerts: AlertsService,
    /** Injected in tests; default () => new Date(). */
    @Optional() @Inject(INTEGRATIONS_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /** One pass for one tenant: reclaim stale claims, claim due calls, run each, record the result. */
  runTenant(_scope: TxScope): Promise<CallRunResult> {
    throw new Error('not implemented');
  }
}
