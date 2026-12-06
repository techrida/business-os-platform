// Unit tests for the alerts processor (no database, no Valkey).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/alerts/alerts.processor.test.ts
import { type Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import type { AlertRuleEvaluator } from './alert-rules';
import { ALERTS_TICK_JOB } from './alerts.constants';
import { AlertsProcessor } from './alerts.processor';

const job = (name: string): Job => ({ name }) as Job;

describe('AlertsProcessor', () => {
  it('runs one tick for the alerts.tick job', async () => {
    const tick = vi
      .fn()
      .mockResolvedValue({ tenants: 0, occurrences: 0, sent: 0, failedTenants: 0 });
    const processor = new AlertsProcessor({ tick } as unknown as AlertRuleEvaluator);
    await processor.process(job(ALERTS_TICK_JOB));
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('refuses an unknown job name', async () => {
    const tick = vi.fn();
    const processor = new AlertsProcessor({ tick } as unknown as AlertRuleEvaluator);
    await expect(processor.process(job('other'))).rejects.toThrow('Unknown alerts job: other');
    expect(tick).not.toHaveBeenCalled();
  });
});
