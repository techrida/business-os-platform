// The one PDF render queue (P7 X-C10): quotations, invoices, purchase orders and delivery orders share one queue,
// one processor and one one-minute sweep. RenderGate controls concurrent Chromium calls.
import { z } from 'zod';

export const DOCUMENT_RENDER_QUEUE = 'document.render';
export const DOCUMENT_RENDER_ONE_JOB = 'document.render.one';
export const DOCUMENT_RENDER_SWEEP_JOB = 'document.render.sweep';
export const DOCUMENT_RENDER_SWEEP_EVERY_MS = 60_000;
/** Jobs the one processor runs at once: a nudged render can start while a long sweep runs. Chromium calls are limited by RenderGate, not by this. */
export const DOCUMENT_RENDER_JOB_CONCURRENCY = 2;

export const DOCUMENT_RENDER_KINDS = [
  'quotation',
  'invoice',
  'purchase_order',
  'delivery_order',
] as const;
export type DocumentRenderKind = (typeof DOCUMENT_RENDER_KINDS)[number];

/** What a `document.render.one` job carries. */
export const DocumentRenderJobSchema = z.strictObject({
  kind: z.enum(DOCUMENT_RENDER_KINDS),
  tenantId: z.guid(),
  organizationId: z.guid(),
  id: z.guid(),
});
export type DocumentRenderJob = z.infer<typeof DocumentRenderJobSchema>;

/** Schedules left by old per-kind render queues; removed once at boot by DocumentRenderScheduler. */
export const LEGACY_RENDER_SCHEDULERS = [
  { queue: 'quotation.render', scheduler: 'quotation.render.sweep' },
  { queue: 'invoice.render', scheduler: 'invoice.render.sweep' },
  { queue: 'purchase-order.render', scheduler: 'purchase-order.render.sweep' },
  { queue: 'delivery-order.render', scheduler: 'delivery-order.render.sweep' },
] as const;
