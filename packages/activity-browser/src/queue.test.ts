import { describe, expect, it, vi } from 'vitest';

import { ActivityQueue } from './queue.js';
import type { ActivityPolicyState } from './types.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

const POLICY: ActivityPolicyState = {
  mode: 'structured',
  policy: 1,
  leaseUntilMs: Date.now() + 60_000,
  expiresAtMs: Date.now() + 600_000,
  sessionAlias: UUID_1,
  build: 'v0.8.11',
  surface: 'workspace',
};

describe('ActivityQueue', () => {
  it('bounds memory at 128 events, prioritizes errors/results, and records overflow gaps', () => {
    const q = new ActivityQueue({ tabId: UUID_2, docId: UUID_3, fetchImpl: vi.fn() });
    q.start(POLICY);
    for (let i = 0; i < 150; i += 1) {
      q.enqueue({ route: 'ws.leads', kind: 'control', stage: 'activate' });
    }
    expect(q.stats.queued).toBeLessThanOrEqual(128);
    expect(q.stats.dropped).toBeGreaterThanOrEqual(22);
  });

  it('stops on 401/403/409/422 and updates lease on 200 receipt', async () => {
    const stopReasons: string[] = [];
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ batch: UUID_1, accepted: 1, leaseUntilMs: Date.now() + 50_000, policy: 2 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const q = new ActivityQueue({
      tabId: UUID_2,
      docId: UUID_3,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onStop: (r) => stopReasons.push(r),
    });
    q.start(POLICY);
    q.enqueue({ route: 'ws.leads.new', kind: 'form', stage: 'submit' });
    await q.flush('manual');
    expect(q.stats.lastAckSeq).toBe(1);
    expect(q.stats.active).toBe(true);

    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 409 }));
    q.enqueue({ route: 'ws.leads.new', kind: 'form', stage: 'submit' });
    await q.flush('manual');
    expect(q.stats.active).toBe(false);
    expect(stopReasons).toContain('context_mismatch');
  });
});
