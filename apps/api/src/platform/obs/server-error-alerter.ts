import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { AlertsService } from '../alerts/alerts.service';
import { TenantRunner } from '../db/tenant-run';
import { ServerErrorWatch, type ServerErrorBurst } from './server-errors';

/** The job name of the sweep that sends `errors.rate` (actor id `system:errors`). */
export const ERRORS_ALERT_JOB = 'errors';
/** When the tenant list cannot be read (the database is away), try again on an error after this long. */
export const ERRORS_ALERT_RETRY_MS = 60_000;

/** The text of one `errors.rate` alert. No customer data: a count and a route template. */
export function errorsRateMessage(_burst: ServerErrorBurst): string {
  throw new Error('not implemented');
}

/** The dedupe key: one alert per UTC hour, whatever the number of bursts in it. */
export function errorsRateDedupeKey(_burst: ServerErrorBurst): string {
  throw new Error('not implemented');
}

/**
 * Turns a burst of API server errors into one `errors.rate` alert per tenant (the same rule as X-G04's
 * server-wide rules). API process only: provided by TelemetryModule.
 */
@Injectable()
export class ServerErrorAlerter implements OnModuleInit {
  private readonly logger = new Logger(ServerErrorAlerter.name);

  constructor(
    private readonly watch: ServerErrorWatch,
    private readonly tenants: TenantRunner,
    private readonly alerts: AlertsService,
  ) {}

  onModuleInit(): void {
    throw new Error('not implemented');
  }

  /** Never throws. */
  async send(_burst: ServerErrorBurst): Promise<void> {
    throw new Error('not implemented');
  }
}
