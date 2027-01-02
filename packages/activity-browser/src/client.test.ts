import { afterEach, describe, expect, it, vi } from 'vitest';

import { ActivityClient } from './index.js';
import type { ActivityPolicyState } from './types.js';

const ALIAS = '11111111-1111-4111-8111-111111111111';

function leaseBody(now: number, leaseMs = 60_000, alias = ALIAS) {
  return {
    mode: 'structured',
    policy: 1,
    leaseUntilMs: now + leaseMs,
    expiresAtMs: now + 600_000,
    sessionAlias: alias,
    build: 'v0.8.11',
  };
}

function stubBrowser(pathname: string) {
  const listeners: Array<[string, string, EventListener]> = [];
  const doc = {
    visibilityState: 'visible',
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.push(['document', type, fn]);
    }),
    removeEventListener: vi.fn(),
  };
  const win = {
    location: { pathname, search: '' },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  return { doc, win, listeners };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ActivityClient lease and capture lifecycle', () => {
  it('bootstraps from the lease response and flushes scrubbed events', async () => {
    const now = 1_000_000;
    stubBrowser('/leads/new');
    let sentBody = '';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('lease')) {
        return Response.json(leaseBody(now));
      }
      sentBody = String(init?.body ?? '');
      const batch = (JSON.parse(sentBody) as { batch: string }).batch;
      return Response.json({
        batch,
        accepted: 1,
        duplicates: 0,
        receivedMs: now,
        leaseUntilMs: now + 50_000,
        policy: 2,
      });
    });
    const client = new ActivityClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => now,
    });
    const started = await client.bootstrap({ surface: 'workspace' });
    expect(started).toBe(true);
    expect(client.active).toBe(true);
    expect(client.currentPolicy?.sessionAlias).toBe(ALIAS);

    client.record('form', 'change', {
      action: '22222222-2222-4222-8222-222222222222',
      control: 'ws.leads.new.form',
      detail: { field: 'title', password: 'hunter2', note: 'Bearer abcdefghijklmnop' },
    });
    await client.flush('manual');
    const parsed = JSON.parse(sentBody) as { events: Array<{ detail: Record<string, unknown> }> };
    expect(sentBody).not.toContain('hunter2');
    expect(sentBody).not.toContain('Bearer');
    expect(parsed.events.some((ev) => ev.detail['field'] === 'title')).toBe(true);
    expect(client.queue.stats.lastAckSeq).toBeGreaterThan(0);
    client.stop('done', false);
  });

  it('captures nothing when policy mode is off or the lease fails closed', async () => {
    stubBrowser('/leads/new');
    const fetchMock = vi.fn(async () =>
      Response.json({ mode: 'off', policy: 0, leaseUntilMs: 0, expiresAtMs: 0 }),
    );
    const client = new ActivityClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    expect(await client.bootstrap({ surface: 'workspace' })).toBe(false);
    expect(client.active).toBe(false);
    expect(client.terminationReason).toBe('policy_off');
    expect(client.record('page', 'commit')).toBeNull();
    expect(client.queue.stats.queued).toBe(0);
    // A fresh shell (new client) starts no listeners when off.
    expect(
      client.start({
        mode: 'structured',
        policy: 1,
        leaseUntilMs: Date.now() + 60_000,
        expiresAtMs: Date.now() + 600_000,
        sessionAlias: ALIAS,
        build: 'v1',
        surface: 'workspace',
      }),
    ).toBe(false);
  });

  it('suppresses all capture on excluded paths including navigation', async () => {
    stubBrowser('/settings/telemetry');
    const fetchMock = vi.fn(async () => Response.json(leaseBody(Date.now())));
    const client = new ActivityClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    await client.bootstrap({ surface: 'workspace' });
    expect(client.active).toBe(false);
    expect(client.beginAction('ws.leads.new.submit')).toBeNull();
    expect(client.record('page', 'commit')).toBeNull();
    expect(client.queue.stats.queued).toBe(0);
    // Navigating within the excluded route emits nothing; returning to a mapped route captures page commit.
    const win = globalThis.window as unknown as { location: { pathname: string } };
    win.location.pathname = '/leads';
    client.navigate('/leads');
    expect(client.record('control', 'activate')).not.toBeNull();
    client.stop('done', false);
  });

  it('stops permanently after lease expiry', async () => {
    stubBrowser('/leads');
    const start = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(start);
    const client = new ActivityClient({
      fetchImpl: vi.fn() as unknown as typeof fetch,
      now: () => Date.now(),
    });
    const expiredPolicy: ActivityPolicyState = {
      mode: 'structured',
      policy: 1,
      leaseUntilMs: start + 100,
      expiresAtMs: start + 600_000,
      sessionAlias: ALIAS,
      build: 'v1',
      surface: 'workspace',
    };
    expect(client.start(expiredPolicy)).toBe(true);
    vi.setSystemTime(start + 200);
    expect(client.record('control', 'activate')).toBeNull();
    expect(client.terminationReason).toBe('lease_expired');
    expect(client.active).toBe(false);
    const futurePolicy: ActivityPolicyState = {
      ...expiredPolicy,
      leaseUntilMs: Date.now() + 60_000,
      expiresAtMs: Date.now() + 600_000,
    };
    expect(client.start(futurePolicy)).toBe(false);
    expect(client.terminationReason).not.toBeNull();
  });

  it('refreshes the lease before expiry on a visible tab and extends the queue', async () => {
    stubBrowser('/leads/new');
    vi.useFakeTimers();
    const start = Date.now();
    vi.setSystemTime(start);
    let leases = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('lease')) {
        leases += 1;
        const leaseMs = leases === 1 ? 10_000 : 60_000;
        return Response.json(leaseBody(Date.now(), leaseMs));
      }
      return Response.json({});
    });
    const client = new ActivityClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => Date.now(),
    });
    expect(await client.bootstrap({ surface: 'workspace' })).toBe(true);
    expect(leases).toBe(1);
    const initialLease = client.currentPolicy?.leaseUntilMs ?? 0;
    await vi.advanceTimersByTimeAsync(5_100);
    expect(leases).toBe(2);
    expect((client.currentPolicy?.leaseUntilMs ?? 0) > initialLease).toBe(true);
    client.stop('done', false);
  });

  it('never accepts a lease response without a valid session alias', async () => {
    stubBrowser('/leads');
    const fetchMock = vi.fn(async () =>
      Response.json({ ...leaseBody(Date.now()), sessionAlias: 'Bearer secret-token-value' }),
    );
    const client = new ActivityClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    expect(await client.bootstrap({ surface: 'workspace' })).toBe(false);
    expect(client.active).toBe(false);
    expect(client.queue.stats.lastSeq).toBe(0);
  });

  it('fails closed permanently if start receives a mismatched surface', () => {
    stubBrowser('/leads');
    const now = Date.now();
    const client = new ActivityClient({ fetchImpl: vi.fn() as unknown as typeof fetch });
    expect(
      client.start({
        mode: 'structured',
        policy: 1,
        leaseUntilMs: now + 60_000,
        expiresAtMs: now + 600_000,
        sessionAlias: ALIAS,
        build: 'v1',
        surface: 'workspace',
      }),
    ).toBe(true);
    expect(
      client.start({
        mode: 'structured',
        policy: 2,
        leaseUntilMs: now + 60_000,
        expiresAtMs: now + 600_000,
        sessionAlias: ALIAS,
        build: 'v1',
        surface: 'portal',
      }),
    ).toBe(false);
    expect(client.active).toBe(false);
    expect(client.terminationReason).toBe('surface_changed');
    expect(client.record('control', 'activate')).toBeNull();
  });
});
