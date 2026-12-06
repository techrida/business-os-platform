import type { TenantSweepResult } from './db.module';

/** Throws when any tenant of a sweep failed, so BullMQ records the job as failed. Returns when none failed. */
export function assertSweepSucceeded(job: string, result: TenantSweepResult): void {
  if (result.failed.length === 0) return;
  const detail = result.failed.map((f) => `${f.tenantId}: ${f.message}`).join('; ');
  throw new Error(
    `${job}: ${result.failed.length} of ${result.tenants} tenant(s) failed: ${detail}`,
  );
}
