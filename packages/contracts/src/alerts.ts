/**
 * Operator alert rules. A unit that adds a rule appends its key here, in its own PR
 * (webhooks.dead, integrations.dead, restore_drill.failed, invariants.failed, errors.rate).
 */
export const ALERT_RULES = [
  'queue.backlog',
  'queue.failed',
  'worker.heartbeat',
  'outbox.dead',
  'outbox.oldest',
  'backup.stale',
  'database.growth',
  'storage.growth',
  // X-S04: a webhook delivery turned dead (raised by the delivery drainer).
  'webhooks.dead',
] as const;

export type AlertRule = (typeof ALERT_RULES)[number];
