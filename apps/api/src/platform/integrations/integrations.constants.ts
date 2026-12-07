// Names and timings of the adapter frame (unit X-S06).
export const INTEGRATIONS_QUEUE = 'integrations';
export const INTEGRATIONS_CALL_JOB = 'integrations.call';
export const INTEGRATIONS_EVERY_MS = 10_000;
/** Copied from outbox.drainer.ts:28-46 (names/platform/keys.md 8a): the same retry timings as email and webhooks. */
export const MAX_ATTEMPTS = 5;
export const BACKOFF_MIN = [1, 5, 10, 20, 24] as const;
export const STALE_CLAIM_MIN = 10;
export const CLAIM_BATCH = 20;
/** Dead calls in a row that move an active connection to `error`. */
export const ERROR_AFTER_DEAD_CALLS = 10;
/** Longest text kept in a summary, an error column or a log line (2 KiB, design-platform.md:295). */
export const SUMMARY_MAX_CHARS = 2048;
export const ADAPTER_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
/** Job names after `system:` in the audit actor id. */
export const INTEGRATIONS_CALL_ACTOR = 'integrations.call';
export const INTEGRATIONS_INBOUND_ACTOR = 'integrations.inbound';
export const INTEGRATIONS_READ_ACTOR = 'integrations.read';
