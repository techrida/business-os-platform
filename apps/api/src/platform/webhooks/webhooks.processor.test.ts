// Unit tests for the webhooks processor and its scheduler (unit X-S04; no database, no Valkey).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.processor.test.ts
// The fan-out and the drain are tested against a real Postgres in their integration tests.
import { type Job, type Queue } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import { type WebhookDrainer } from './webhooks.drainer';
import { type WebhookFanout, WebhooksScheduler } from './webhooks.fanout';
import { WebhooksProcessor } from './webhooks.processor';

const job = (name: string): Job => ({ name }) as Job;

describe('WebhooksProcessor', () => {
  it('P1 runs the fan-out, the drain, and refuses other jobs', async () => {
    const sweep = vi.fn().mockResolvedValue({ tenants: 0, failedTenants: 0, created: 0 });
    const drainOnce = vi.fn().mockResolvedValue({
      tenants: 0,
      failedTenants: 0,
      claimed: 0,
      delivered: 0,
      failed: 0,
      dead: 0,
      disabled: 0,
    });
    const processor = new WebhooksProcessor(
      { sweep } as unknown as WebhookFanout,
      { drainOnce } as unknown as WebhookDrainer,
    );

    await processor.process(job('webhooks.fanout'));
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(drainOnce).not.toHaveBeenCalled();

    await processor.process(job('webhooks.deliver'));
    expect(drainOnce).toHaveBeenCalledTimes(1);

    await expect(processor.process(job('x'))).rejects.toThrow('Unknown webhooks job: x');
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(drainOnce).toHaveBeenCalledTimes(1);
  });
});

describe('WebhooksScheduler', () => {
  it('P2 registers both jobs every 10 seconds', async () => {
    const upsertJobScheduler = vi.fn().mockResolvedValue(undefined);
    const scheduler = new WebhooksScheduler({ upsertJobScheduler } as unknown as Queue);

    await scheduler.onApplicationBootstrap();

    expect(upsertJobScheduler).toHaveBeenCalledTimes(2);
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'webhooks.fanout.every-10s',
      { every: 10_000 },
      { name: 'webhooks.fanout', opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'webhooks.deliver.every-10s',
      { every: 10_000 },
      { name: 'webhooks.deliver', opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  });
});
