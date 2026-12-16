import { z } from 'zod';

import { CorrelationIdSchema } from './me.js';

export const VitalNameSchema = z.enum(['LCP', 'CLS', 'INP', 'FCP', 'TTFB']);
export type VitalName = z.infer<typeof VitalNameSchema>;

/**
 * One web-vitals sample. Body of `POST /telemetry/vitals` (workspace) and
 * `POST /v1/telemetry/vitals` (API). `value` is in the metric's own unit
 * (milliseconds for LCP, INP, FCP and TTFB; unitless for CLS).
 */
export const VitalsSchema = z.object({
  name: VitalNameSchema,
  value: z.number().finite().nonnegative(),
  /** Page route template or pathname; the API maps unknown routes to `other`. */
  route: z.string().min(1).max(200),
  /** Metric id from the browser (`metric.id`). */
  id: z.string().min(1).max(100),
});
export type Vitals = z.infer<typeof VitalsSchema>;

/** Body of `POST /telemetry/vitals` (workspace only): the page's samples sent together. The API still takes one sample. */
export const VitalsBatchSchema = z.array(VitalsSchema).min(1).max(5);
export type VitalsBatch = z.infer<typeof VitalsBatchSchema>;

/** Longest path a page error report carries. Same limit as a vitals route. */
export const PAGE_ERROR_ROUTE_MAX = 200;

/** The digest shape the API accepts: what Next.js puts on a server render error. */
export const PAGE_ERROR_DIGEST_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/**
 * One crash of a staff page, sent by the error page. Body of `POST /telemetry/errors` (workspace) and
 * `POST /v1/telemetry/errors` (API). It never carries the error message or a stack: only the reference the
 * person sees, the digest Next.js gave a server render error, and the path without its query.
 */
export const PageErrorReportSchema = z
  .object({
    /** The reference the error page shows; the API writes it into its log line. */
    correlationId: CorrelationIdSchema,
    /** Next.js digest of a server render error; null for an error thrown in the browser. */
    digest: z.string().regex(PAGE_ERROR_DIGEST_PATTERN).nullable(),
    /** `location.pathname`, never the query string. */
    route: z
      .string()
      .min(1)
      .max(PAGE_ERROR_ROUTE_MAX)
      .regex(/^\/[^\s?#]*$/),
  })
  .strict();
export type PageErrorReport = z.infer<typeof PageErrorReportSchema>;
