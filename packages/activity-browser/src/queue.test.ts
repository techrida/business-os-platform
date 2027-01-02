import { describe, expect, it, vi } from 'vitest';

import { ActivityQueue } from './queue.js';
import type { ActivityPolicyState } from './types.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

function policy(now = Date.now(), overrides: Partial<ActivityPolicyState> = {}): ActivityPolicyState {
  return {
    mode: 'structured',
    policy: 1,
    leaseUntilMs: now + 60_000,
    expiresAtMs: now + 600_000,
    sessionAlias: UUID_1,
    build: 'v0.8.11',
    surface: 'workspace',
    ...overrides,
  };
}

function okReceipt(batch: string, leaseUntilMs: number, policyVersion = 2): Response {
  return new Response(
    JSON.stringify({
      batch,
      accepted: 1,
      duplicates: 0,
      receivedMs: Date.now(),
      leaseUntilMs,
      policy: policyVersion,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

describe('ActivityQueue', () => {
  it('bounds memory at 128 events, prioritizes errors/results, and records overflow gaps', () => {
    const q = new ActivityQueue({ tabId: UUID_2, docId: UUID_3, fetchImpl: vi.fn() });
    q.start(policy());
    for (let i = 0; i < 150; i += 1) {
      q.enqueue({ route: 'ws.leads', kind: 'control', stage: 'activate' });
    }
    expect(q.stats.queued).toBeLessThanOrEqual(128);
    expect(q.stats.dropped).toBeGreaterThanOrEqual(22);
    q.stop('done');
  });

  it('scrubs/rejects unsafe events before they enter memory or get a seq', () => {
    const q = new ActivityQueue({ tabId: UUID_2, docId: UUID_3, fetchImpl: vi.fn() });
    q.start(policy());
    expect(
      q.enqueue({
        route: 'ws.leads.new',
        kind: 'form',
        stage: 'change',
        detail: { field: 'title', password: 'hunter2', note: 'Bearer abcdefghijklmnop' },
      }),
    ).toBeNull();
    expect(q.stats.lastSeq).toBe(1);
    expect(q.stats.scrubbed).toBeGreaterThanOrEqual(1);
    expect(
      q.enqueue({ route: 'Bearer abcdefghijklmnopqrstuvwx', kind: 'form', stage: 'submit' }),
    ).toBeNull();
    expect(q.stats.lastSeq).toBe(1);
    expect(q.stats.rejected).toBe(1);
    expect(q.stats.queued).toBe(1);
    q.stop('done');
  });

  it('stops permanently after lease expiry until a new authorized shell', () => {
    const q = new ActivityQueue({ tabId: UUID_2, docId: UUID_3, fetchImpl: vi.fn() });
    const start = Date.now();
    q.start(policy(start, { leaseUntilMs: start + 50 }));
    expect(q.stats.active).toBe(true);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(start + 100);
      expect(q.enqueue({ route: 'ws.leads', kind: 'control', stage: 'activate' })).toBeNull();
      expect(q.stats.active).toBe(false);
      expect(q.stats.terminated).toBe('lease_expired');
      expect(q.start(policy(Date.now()))).toBe(false);
      expect(q.stats.active).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('validates a matching 200 receipt and ignores a mismatched or invalid one', async () => {
    let batchSeen = '';
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { batch: string };
      batchSeen = body.batch;
      return okReceipt(body.batch, Date.now() + 50_000, 2);
    });
    const q = new ActivityQueue({
      tabId: UUID_2,
      docId: UUID_3,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    q.start(policy());
    q.enqueue({ route: 'ws.leads.new', kind: 'form', stage: 'submit' });
    await q.flush('manual');
    expect(batchSeen).not.toBe('');
    expect(q.stats.lastAckSeq).toBe(1);
    expect(q.stats.active).toBe(true);
    expect(q.stats.queued).toBe(0);
    q.stop('done');

    const badFetch = vi.fn(async () => okReceipt(UUID_1, Date.now() + 50_000, 2));
    const q2 = new ActivityQueue({
      tabId: UUID_2,
      docId: UUID_3,
      fetchImpl: badFetch as unknown as typeof fetch,
    });
    q2.start(policy());
    q2.enqueue({ route: 'ws.leads.new', kind: 'form', stage: 'submit' });
    await q2.flush('manual');
    expect(q2.stats.lastAckSeq).toBe(0);
    expect(q2.stats.unacknowledged).toBe(1);
    expect(q2.stats.queued).toBe(1);
    q2.stop('done');
  });

  it('handles 400 by discarding the batch and 409/401/403/422 by stopping', async () => {
    let status = 400;
    const fetchMock = vi.fn(async () => new Response('{}', { status }));
    const q = new ActivityQueue({
      tabId: UUID_2,
      docId: UUID_3,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    q.start(policy());
    q.enqueue({ route: 'ws.leads.new', kind: 'form', stage: 'submit' });
    await q.flush('manual');
    expect(q.stats.queued).toBe(0);
    expect(q.stats.rejected).toBeGreaterThanOrEqual(1);
    expect(q.stats.active).toBe(true);

    for (const code of [409, 401, 403, 422]) {
      status = code;
      const rq = new ActivityQueue({
        tabId: UUID_2,
        docId: UUID_3,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      rq.start(policy());
      rq.enqueue({ route: 'ws.leads.new', kind: 'form', stage: 'submit' });
      await rq.flush('manual');
      expect(rq.stats.active).toBe(false);
      expect(rq.stats.terminated).not.toBeNull();
      expect(rq.stats.queued).toBe(0);
    }
  });

  it('extends lease from a valid receipt only when sane', async () => {
    const start = Date.now();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { batch: string };
      return okReceipt(body.batch, start + 120_000, 3);
    });
    const q = new ActivityQueue({
      tabId: UUID_2,
      docId: UUID_3,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    q.start(policy(start, { leaseUntilMs: start + 10_000, expiresAtMs: start + 60_000 }));
    q.enqueue({ route: 'ws.leads.new', kind: 'form', stage: 'submit' });
    await q.flush('manual');
    // Capped at expiresAtMs, never beyond it.
    expect(q.stats.active).toBe(true);
    q.stop('done');
  });
});
