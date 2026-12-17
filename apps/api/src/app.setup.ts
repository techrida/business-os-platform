import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ErrorBody } from '@bos/contracts';
import type { NextFunction, Request, Response } from 'express';

import { newCorrelationId } from './platform/obs/correlation';

/** Largest request body the API accepts (the telemetry route enforces a stricter 2 KB on top). */
export const BODY_LIMIT = '16kb';

/**
 * Saving a full posting rule set replaces all ~180 rules in one PUT (~36 KB JSON), which exceeds
 * the default 16 KB cap. Only that route receives the higher ceiling.
 */
export const RULE_SET_BODY_LIMIT = '256kb';

const RULE_SET_RULES_PATH = /^\/v1\/gl\/rule-sets\/[^/]+\/rules$/;

function isRuleSetSave(req: Pick<Request, 'method' | 'path' | 'url'>): boolean {
  const path = req.path ?? req.url?.split('?')[0] ?? '';
  return req.method === 'PUT' && RULE_SET_RULES_PATH.test(path);
}

function isJsonContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const media = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return media === 'application/json' || media.endsWith('+json');
}

/**
 * Body-parser rejects an oversized or malformed body before Nest routes the request, so the
 * exception filter never sees it. This Express error handler (registered right after the
 * parsers) gives those two failures the same `ErrorBody` shape as every other error.
 * Anything else is passed on untouched.
 *
 * The correlation middleware has not run yet at this point, so the id comes from a valid
 * `x-request-id` header or is freshly generated, and is echoed on the response.
 */
export function bodyParserErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const type = typeof err === 'object' && err !== null && 'type' in err ? err.type : undefined;
  const limit = isRuleSetSave(req) ? RULE_SET_BODY_LIMIT : BODY_LIMIT;
  const problem =
    type === 'entity.too.large'
      ? { status: 413, code: 'payload_too_large', message: `Request body exceeds ${limit}` }
      : type === 'entity.parse.failed'
        ? { status: 400, code: 'bad_request', message: 'Request body is not valid JSON' }
        : undefined;
  if (problem === undefined) {
    next(err);
    return;
  }
  const header = req.headers['x-request-id'];
  const correlationId = newCorrelationId(typeof header === 'string' ? header : undefined);
  const body: ErrorBody = {
    error: { code: problem.code, message: problem.message, correlationId },
  };
  res.setHeader('x-request-id', correlationId);
  res.status(problem.status).json(body);
}

/**
 * Settings every HTTP app in this repo needs, applied by `main.ts` and by the e2e tests so tests
 * exercise the same configuration as production.
 *
 * - Body limits: a small cap on JSON and urlencoded bodies stops a caller from making the
 *   process buffer megabytes before any guard has looked at the request.
 * - Body-parser errors: mapped to the ErrorBody shape (see bodyParserErrorHandler).
 * - Trust proxy: Caddy sits in front, so `req.ip` and `X-Forwarded-*` come from one hop we
 *   control. `1` trusts exactly one proxy, so `req.ip` is the rightmost `X-Forwarded-For` entry;
 *   `true` would take the leftmost and let a client spoof its address. Caddy sends that header as
 *   exactly `{client_ip}`, resolved with `trusted_proxies_strict` against `CADDY_TRUSTED_PROXIES`,
 *   so behind a trusted edge `req.ip` is the real visitor and a made-up leftmost entry is dropped.
 * - No global prefix: controllers spell out `v1/...` themselves and the health routes have none.
 * - Shutdown hooks: SIGTERM closes the HTTP server, the DB pool and the metrics server cleanly.
 */
export function configureApp(app: INestApplication): void {
  const express = app as NestExpressApplication;
  express.useBodyParser('json', {
    limit: RULE_SET_BODY_LIMIT,
    type: (req) => isRuleSetSave(req as Request) && isJsonContentType(req.headers['content-type']),
  });
  express.useBodyParser('json', { limit: BODY_LIMIT });
  express.useBodyParser('urlencoded', { limit: BODY_LIMIT, extended: true });
  express.use(bodyParserErrorHandler);
  express.set('trust proxy', 1);
  express.disable('x-powered-by');
  app.enableShutdownHooks();
}
