import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { AlertsService } from '../alerts/alerts.service';
import { TenantRunner } from '../db/tenant-run';
import { ServerErrorWatch, type ServerErrorBurst } from './server-errors';

/** The job name of the sweep that sends `errors.rate` (actor id `system:errors`). */
export const ERRORS_ALERT_JOB = 'errors';
/** When the tenant list cannot be read (the database is away), try again on an error after this long. */
export const ERRORS_ALERT_RETRY_MS = 60_000;

/** The text of one `errors.rate` alert. No customer data: a count and a route template. */
export function errorsRateMessage(burst: ServerErrorBurst): string {
  return `${burst.count} server errors (HTTP 500 and above) in the last 5 minutes. Last route: ${burst.route}.`;
}

/** The dedupe key: one alert per UTC hour, whatever the number of bursts in it. */
export function errorsRateDedupeKey(burst: ServerErrorBurst): string {
  return `errors.rate:${Math.floor(burst.atMs / 3_600_000)}`;
}

/**
 * Turns a burst of API server errors into one `errors.rate` alert per tenant (the same rule as X-G04's
 * server-wide rules). API process only: provided by TelemetryModule.
 */
@Injectable()
export class ServerErrorAlerter implements OnModuleInit {
  private readonly logger = new Logger(ServerErrorAlerter.name);
  /**
   * The hour bucket whose alert went out to every tenant. A burst in that same hour does no sweep at
   * all, so a long outage does not run one transaction per tenant every few minutes, and a Valkey
   * outage (when every `raise` sends without a claim) still sends at most one message per hour.
   */
  private sentDedupeKey: string | null = null;

  constructor(
    private readonly watch: ServerErrorWatch,
    private readonly tenants: TenantRunner,
    private readonly alerts: AlertsService,
  ) {}

  onModuleInit(): void {
    this.watch.onBurst((burst) => {
      void this.send(burst);
    });
  }

  /** Never throws. */
  async send(burst: ServerErrorBurst): Promise<void> {
    this.logger.warn(
      `server errors: ${burst.count} in 5 minutes, last ${burst.route} (correlationId=${burst.correlationId ?? 'none'})`,
    );
    const dedupeKey = errorsRateDedupeKey(burst);
    if (dedupeKey === this.sentDedupeKey) return;
    const alert = {
      rule: 'errors.rate' as const,
      message: errorsRateMessage(burst),
      dedupeKey,
      ...(burst.correlationId === null ? {} : { correlationId: burst.correlationId }),
    };
    try {
      const result = await this.tenants.forEachTenant(ERRORS_ALERT_JOB, async (scope) => {
        await this.alerts.raise(scope, alert);
      });
      if (result.failed.length > 0) {
        this.watch.retryAfter(ERRORS_ALERT_RETRY_MS);
        return;
      }
      this.sentDedupeKey = dedupeKey;
    } catch (error) {
      this.logger.error(
        `errors.rate alert could not be sent: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      this.watch.retryAfter(ERRORS_ALERT_RETRY_MS);
    }
  }
}
