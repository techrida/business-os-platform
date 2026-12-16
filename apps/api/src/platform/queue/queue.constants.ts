/** The one BullMQ queue P0 needs. Business queues arrive with their modules in P1. */
export const SYSTEM_QUEUE = 'system';
export const HEARTBEAT_JOB = 'system.heartbeat';
export const HEARTBEAT_INTERVAL_MS = 15_000;
/**
 * The worker reports unhealthy when no heartbeat was processed for this long (4 intervals).
 * It catches a worker that is alive as a process but cut off from Valkey.
 */
export const HEARTBEAT_STALE_AFTER_MS = 4 * HEARTBEAT_INTERVAL_MS;

/** One queue for timed clean-up jobs (P7 X-C21). */
export const MAINTENANCE_QUEUE = 'maintenance';
export const MAINTENANCE_SWEEP_JOB = 'maintenance.sweep';
/** 20:15 UTC = 02:00 in Kathmandu, a quiet hour. */
export const MAINTENANCE_SWEEP_CRON = '15 20 * * *';
export const MAINTENANCE_SWEEP_TZ = 'UTC';
/** The audit actor of the sweep becomes `system:idempotency-retention`. */
export const IDEMPOTENCY_RETENTION_JOB_PREFIX = 'idempotency-retention';
/** Keys older than this are deleted. */
export const IDEMPOTENCY_RETENTION_DAYS = 7;
/** Rows deleted per transaction. Each deleted row writes one audit event, so the batch stays small. */
export const IDEMPOTENCY_RETENTION_BATCH = 1_000;
/** Batches per tenant per run; the rest waits for the next night. */
export const IDEMPOTENCY_RETENTION_MAX_BATCHES = 50;

/** The nightly invariants job (P7 X-G13), handled by SystemProcessor on SYSTEM_QUEUE. */
export const INVARIANTS_NIGHTLY_JOB = 'invariants.nightly';
/** 20:45 UTC = 02:30 in Kathmandu, after the maintenance sweep (20:15 UTC). */
export const INVARIANTS_NIGHTLY_CRON = '45 20 * * *';
export const INVARIANTS_NIGHTLY_TZ = 'UTC';
/** The audit actor of the job becomes `system:invariants.nightly` (names/platform/keys.md section 5c). */
export const INVARIANTS_JOB_PREFIX = 'invariants.nightly';
/** At most this many ids are kept per finding; the message names the first. */
export const INVARIANTS_SAMPLE_MAX = 20;
