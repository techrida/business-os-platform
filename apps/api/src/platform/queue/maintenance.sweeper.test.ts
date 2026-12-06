import { describe, expect, it, vi } from 'vitest';

import {
  MaintenanceProcessor,
  MaintenanceScheduler,
  type MaintenanceSweepResult,
  type MaintenanceSweeper,
} from './maintenance.sweeper';
import { MAINTENANCE_QUEUE, MAINTENANCE_SWEEP_JOB } from './queue.constants';

const CLEAN: MaintenanceSweepResult = {
  tenants: 1,
  idempotencyKeysDeleted: 0,
  failed: [],
  missing: [],
};

describe('MaintenanceProcessor', () => {
  it('runs the sweep for maintenance.sweep and refuses any other job', async () => {
    const sweeper = { sweep: vi.fn().mockResolvedValue(CLEAN) };
    const processor = new MaintenanceProcessor(sweeper as unknown as MaintenanceSweeper);
    await expect(processor.process({ name: MAINTENANCE_SWEEP_JOB } as never)).resolves.toEqual(
      CLEAN,
    );
    expect(sweeper.sweep).toHaveBeenCalledTimes(1);
    await expect(processor.process({ name: 'other' } as never)).rejects.toThrow(
      'Unknown maintenance job: other',
    );
    expect(sweeper.sweep).toHaveBeenCalledTimes(1);

    // A failed tenant fails the job, so BullMQ records it (assertSweepSucceeded, as every other sweep).
    sweeper.sweep.mockResolvedValueOnce({
      ...CLEAN,
      failed: [{ tenantId: 't1', message: 'boom' }],
    });
    await expect(processor.process({ name: MAINTENANCE_SWEEP_JOB } as never)).rejects.toThrow(
      /t1: boom/,
    );
  });
});
