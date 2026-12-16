import { PageErrorReportSchema, VitalsSchema } from '@bos/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  PayloadTooLargeException,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { PinoLogger } from 'nestjs-pino';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { MetricsService } from '../../platform/obs/metrics.service';

/** Largest accepted request body. A vitals sample is about 100 bytes; this leaves room and stops abuse. */
export const MAX_VITALS_BODY_BYTES = 2048;
/** Largest accepted page error report. A report is about 150 bytes. */
export const MAX_PAGE_ERROR_BODY_BYTES = 1024;

/**
 * Routes allowed as a metric label. The browser sends any pathname, and an open label set would let a
 * client create unlimited time series in Prometheus (and run the API out of memory). Anything not
 * listed is recorded as `other`. Add routes here as the workspace grows.
 */
export const VITALS_ROUTE_ALLOWLIST: ReadonlySet<string> = new Set(['/', '/staff-only']);
export const OTHER_ROUTE = 'other';

/** The `app` label on every vitals metric sent from the workspace web app. */
const WORKSPACE_APP = 'workspace';

export function labelForRoute(route: string): string {
  return VITALS_ROUTE_ALLOWLIST.has(route) ? route : OTHER_ROUTE;
}

/** The fields of one `web.page_error` line: the reference, the digest and the path. Never a message or stack. */
interface PageErrorEvent {
  event: 'web.page_error';
  app: 'workspace';
  route: string;
  digest: string | null;
  correlationId: string;
}

function logPageError(fallback: Logger, event: PageErrorEvent): void {
  const root: PinoLogger['logger'] | undefined = PinoLogger.root;
  // Error level on purpose: LOG_LEVEL=error is a supported deployment setting, and the reference the
  // person sees must still match a line in the log.
  if (root === undefined) {
    fallback.error({ msg: 'page error', ...event });
    return;
  }
  root.error({ context: 'TelemetryController', ...event }, 'page error');
}

/** Bytes actually received when Nest kept the raw body, else the re-serialised parsed body. */
function receivedBytes(req: RawBodyRequest<Request> | undefined, body: unknown): number {
  const raw = req?.rawBody;
  if (raw !== undefined) return raw.byteLength;
  return Buffer.byteLength(JSON.stringify(body) ?? '', 'utf8');
}

// Any signed-in user's browser reports its own Web Vitals.
@AnyAuthenticated()
@Controller('v1/telemetry')
export class TelemetryController {
  private readonly logger = new Logger(TelemetryController.name);

  constructor(private readonly metrics: MetricsService) {}

  @Post('vitals')
  @HttpCode(202)
  vitals(
    @Headers('content-length') contentLength: string | undefined,
    @Body() body: unknown,
    @Req() req?: RawBodyRequest<Request>,
  ): void {
    // Two checks on purpose. The header lets us refuse early without trusting the parsed body, but a
    // client can lie in it (or use chunked encoding, which has none), so the received bytes are measured too.
    const declared = contentLength === undefined ? Number.NaN : Number(contentLength);
    if (declared > MAX_VITALS_BODY_BYTES) {
      throw new PayloadTooLargeException('Request body too large');
    }
    if (receivedBytes(req, body) > MAX_VITALS_BODY_BYTES) {
      throw new PayloadTooLargeException('Request body too large');
    }

    const parsed = VitalsSchema.safeParse(body);
    if (!parsed.success) {
      // Field names only: echoing values back would reflect attacker-controlled text.
      const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'body'))];
      throw new BadRequestException(`Invalid vitals sample: ${fields.join(', ')}`);
    }

    const { name, value, route } = parsed.data;
    if (name === 'LCP') {
      // The histogram is in seconds; the browser reports milliseconds.
      this.metrics.observeWebVitalLcp(WORKSPACE_APP, labelForRoute(route), value / 1000);
    }
    // CLS, INP, FCP and TTFB are valid but not recorded in P0: accept so the browser need not retry.
  }

  @Post('errors')
  @HttpCode(202)
  pageError(
    @Headers('content-length') contentLength: string | undefined,
    @Body() body: unknown,
    @Req() req?: RawBodyRequest<Request>,
  ): void {
    const declared = contentLength === undefined ? Number.NaN : Number(contentLength);
    if (declared > MAX_PAGE_ERROR_BODY_BYTES) {
      throw new PayloadTooLargeException('Request body too large');
    }
    if (receivedBytes(req, body) > MAX_PAGE_ERROR_BODY_BYTES) {
      throw new PayloadTooLargeException('Request body too large');
    }

    const parsed = PageErrorReportSchema.safeParse(body);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'body'))];
      throw new BadRequestException(`Invalid page error report: ${fields.join(', ')}`);
    }

    this.metrics.countPageError('workspace');
    logPageError(this.logger, {
      event: 'web.page_error',
      app: 'workspace',
      route: parsed.data.route,
      digest: parsed.data.digest,
      correlationId: parsed.data.correlationId,
    });
  }
}
