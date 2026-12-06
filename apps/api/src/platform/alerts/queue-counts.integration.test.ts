// readQueueCounts against a real Valkey (testcontainers) with BullMQ.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/alerts/queue-counts.integration.test.ts
import { randomUUID } from 'node:crypto';

import { Queue, QueueEvents, Worker } from 'bullmq';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { redisOptionsFromUrl } from '../queue/redis-options';
import { readQueueCounts } from './queue-counts';

describe('readQueueCounts against a real Valkey', () => {
  let container: StartedTestContainer;
  let connection: ReturnType<typeof redisOptionsFromUrl>;
  const queues: Queue[] = [];

  const newQueue = (): Queue => {
    const queue = new Queue(`it-${randomUUID()}`, { connection });
    queues.push(queue);
    return queue;
  };

  beforeAll(async () => {
    container = await new GenericContainer('valkey/valkey:9.1-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start();
    connection = redisOptionsFromUrl(
      `redis://${container.getHost()}:${container.getMappedPort(6379)}`,
    );
  }, 120_000);

  afterAll(async () => {
    await Promise.all(queues.map((q) => q.close()));
    await container?.stop();
  });

  it('counts waiting and delayed jobs of a queue', async () => {
    const queue = newQueue();
    await queue.add('a', { n: 1 });
    await queue.add('b', { n: 2 });
    await queue.add('c', { n: 3 }, { delay: 60_000 });
    const counts = await readQueueCounts(queue, Date.now());
    expect(counts).toMatchObject({ queue: queue.name, waiting: 2, delayed: 1, failed: 0 });
    expect(counts.recentFailed).toEqual([]);
  });
});
