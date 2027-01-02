import { describe, expect, it, vi } from 'vitest';

import { ServiceFactWriter, classifyServerError } from './index.js';

describe('activity-server', () => {
  it('classifies missing Server Action errors safely', () => {
    expect(classifyServerError(new Error('Failed to find Server Action "abc123"'))).toEqual({
      stage: 'action_missing',
      code: 'stale_deployment_action_missing',
    });
    expect(classifyServerError(new TypeError('boom')).stage).toBe('exception');
  });

  it('bounds writer queue, flushes batches, and counts drops', async () => {
    const received: number[] = [];
    const writer = new ServiceFactWriter({
      maxFacts: 4,
      flushBatch: 10,
      sink: async (facts) => {
        received.push(facts.length);
      },
    });
    for (let i = 0; i < 6; i += 1) {
      writer.enqueue({
        environment: 'test',
        service: 'api',
        build: 'v0.8.11',
        occurredAtMs: Date.now(),
        scoped: false,
        kind: 'error',
        stage: 'exception',
        result: 'failure',
        detail: {},
      });
    }
    expect(writer.stats.dropped).toBe(2);
    await writer.shutdown();
    expect(received).toEqual([4]);
  });

  it('counts drops when sink throws without crashing', async () => {
    const writer = new ServiceFactWriter({
      sink: vi.fn(async () => {
        throw new Error('diag down');
      }),
    });
    writer.enqueue({
      environment: 'test',
      service: 'api',
      build: 'v0.8.11',
      occurredAtMs: Date.now(),
      scoped: false,
      kind: 'request',
      stage: 'response',
      result: 'success',
      detail: {},
    });
    await writer.flush();
    expect(writer.stats.dropped).toBe(1);
  });
});
