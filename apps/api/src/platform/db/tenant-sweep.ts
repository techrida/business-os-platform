import type { TenantSweepResult } from './db.module';

/** Throws when any tenant of a sweep failed, so BullMQ records the job as failed. Returns when none failed. */
export function assertSweepSucceeded(job: string, result: TenantSweepResult): void {
  void job;
  void result;
  throw new Error('not implemented');
}
