// Names and numbers of the webhook jobs (unit X-S04). Same timings as the email outbox (outbox.drainer.ts:28-46).
export const WEBHOOKS_QUEUE = 'webhooks';
/** Turns new app.domain_events rows into app.webhook_deliveries rows. Actor system:webhooks.fanout. */
export const WEBHOOKS_FANOUT_JOB = 'webhooks.fanout';
/** Sends pending deliveries. Actor system:webhooks.deliver. */
export const WEBHOOKS_DELIVER_JOB = 'webhooks.deliver';
export const WEBHOOKS_FANOUT_SCHEDULER_ID = 'webhooks.fanout.every-10s';
export const WEBHOOKS_DELIVER_SCHEDULER_ID = 'webhooks.deliver.every-10s';
export const WEBHOOKS_EVERY_MS = 10_000;
/** New deliveries per tenant per fan-out run. */
export const WEBHOOK_FANOUT_BATCH = 500;
/**
 * Events older than this are never fanned out (a worker that was down longer misses them). Seven days, so a weekend
 * outage loses nothing (R-75); the filter uses domain_events_tenant_occurred_idx.
 */
export const WEBHOOK_FANOUT_LOOKBACK_HOURS = 168;
export const WEBHOOK_CLAIM_BATCH = 20;
/** The fifth failure makes the row dead. */
export const WEBHOOK_MAX_ATTEMPTS = 5;
/** Minutes to wait after failure n (index n-1); the 24 is unused at 5 attempts, as in BACKOFF_MIN. */
export const WEBHOOK_BACKOFF_MIN = [1, 5, 10, 20, 24] as const;
/** A `sending` row older than this belongs to a drainer that crashed (a pass takes at most 20 x 10 s). */
export const WEBHOOK_STALE_CLAIM_MIN = 10;
/** last_error is cut to this many characters (2 KiB of the answer, AC-9). */
export const WEBHOOK_LAST_ERROR_MAX = 2048;
export const WEBHOOK_TEST_MESSAGE = 'Test delivery from Business OS';
export const WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 300;
export const WEBHOOK_DISABLED_REASON = 'Switched off after 20 deliveries in a row failed.';
export const WEBHOOK_DELETED_ERROR = 'The webhook was deleted before this delivery was sent.';
/** A waiting delivery whose event type the webhook no longer lists (review fix: never send an unsubscribed type). */
export const WEBHOOK_TYPE_DROPPED_ERROR =
  'The webhook stopped listening to this event type before this delivery was sent.';
export const WEBHOOK_RECLAIMED_DEAD_ERROR = 'The sender stopped while sending, no attempts left.';
