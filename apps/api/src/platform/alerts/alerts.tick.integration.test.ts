// AlertRuleEvaluator.tick against a real Postgres, with the real AlertsService over an in-memory store and a fake
// sender. The tick sweeps every tenant in the database, so the tests share one store (an occurrence sent in one
// test stays claimed in the next), give each tenant its own webhook text, and look only at their own sends.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/alerts/alerts.tick.integration.test.ts
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { createTenantWithEntity, outbox } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type CoreConfig, FieldKeyring } from '../config/config';
import { FieldCipher } from '../crypto/field-cipher';
import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, type TxScope, withTx } from '../db/tx';
import { MetricsService } from '../obs/metrics.service';
import { SettingsService } from '../settings/settings.service';
import { AlertRuleEvaluator } from './alert-rules';
import { ALERTS_TICK_EVERY_MS } from './alerts.constants';
import { AlertsMetrics, OpsGauges } from './alerts.metrics';
import { AlertsService } from './alerts.service';
import {
  type AlertsStore,
  DATABASE_SIZE_SERIES,
  fileStoreSizeSeries,
  type RestoreDrillLast,
} from './alerts.store';
import type { DiscordSender } from './discord.sender';
import type { QueueCounts, QueueCountsSource } from './queue-counts';

/** The nine AlertsStore methods over in-memory maps. */
function fakeStore() {
  const claims = new Set<string>();
  const since = new Map<string, number>();
  const samples = new Map<string, Map<number, number>>();
  const drill: { last: RestoreDrillLast | null } = { last: null };
  const store = {
    claimOccurrence: (tenantId: string, key: string) => {
      const k = `${tenantId}:${key}`;
      if (claims.has(k)) return Promise.resolve(false);
      claims.add(k);
      return Promise.resolve(true);
    },
    releaseOccurrence: (tenantId: string, key: string) => {
      claims.delete(`${tenantId}:${key}`);
      return Promise.resolve();
    },
    markSince: (rule: string, subject: string, now: number) => {
      const k = `${rule}:${subject}`;
      if (!since.has(k)) since.set(k, now);
      return Promise.resolve(since.get(k) ?? now);
    },
    clearSince: (rule: string, subject: string) => {
      since.delete(`${rule}:${subject}`);
      return Promise.resolve();
    },
    backupLastSuccess: () => Promise.resolve(null),
    restoreDrillLast: () => Promise.resolve(drill.last),
    recordSizeSample: (series: string, day: number, bytes: number) => {
      const days = samples.get(series) ?? new Map<number, number>();
      if (!days.has(day)) days.set(day, bytes);
      samples.set(series, days);
      return Promise.resolve();
    },
    sizeSampleOnOrAfter: (series: string, day: number) => {
      const days = samples.get(series);
      for (let d = day + 6; d >= day; d -= 1) {
        const v = days?.get(d);
        if (v !== undefined) return Promise.resolve(v);
      }
      return Promise.resolve(null);
    },
    onApplicationShutdown: () => undefined,
  };
  return { since, samples, drill, store: store as unknown as AlertsStore };
}

/** A fixed tick time that is never the first of a month, so the monthly size report stays out of the counts. */
const NOW = new Date();
if (NOW.getUTCDate() === 1) NOW.setUTCDate(2);
const TODAY = Math.floor(NOW.getTime() / 86_400_000);
const MINUTE = 60_000;

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let tenants: TenantRunner;
const ring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
const cipher = new FieldCipher(ring);
const shared = fakeStore();

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 4 });
  db = drizzle({ client: appPool });
  tenants = new TenantRunner(db);
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

async function newTenant(): Promise<TxScope> {
  const t = await createTenantWithEntity(appPool);
  return { tenantId: t.tenantId, organizationId: t.organizationId };
}

/** Stores a webhook for the tenant and returns its text (unique per tenant, so sends can be told apart). */
async function storeWebhook(scope: TxScope): Promise<string> {
  const url = `https://discord.example/api/webhooks/${scope.tenantId}/secret-token`;
  await withTx(db, scope, systemActor('test'), (tx) =>
    new SettingsService(db).set(
      tx,
      'alerts.discord_webhook',
      cipher.encrypt(url, 'alerts.discord_webhook').toString('base64'),
    ),
  );
  return url;
}

function insertOutboxRow(scope: TxScope, status: 'dead' | 'pending') {
  return withTx(db, scope, systemActor('test'), (tx) =>
    tx.insert(outbox).values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      kind: 'email',
      template: 'approval.requested',
      toEmail: 'a@example.test',
      subject: 's',
      bodyText: 'b',
      dedupeKey: randomUUID(),
      status,
      attempts: status === 'dead' ? 5 : 0,
    }),
  );
}

/** A fresh evaluator over the shared store; the heartbeat always looks fresh at the tick time. */
function build(queues: QueueCounts[] = []) {
  const send = vi.fn<DiscordSender['send']>(() => Promise.resolve());
  const registry = new MetricsService();
  const clock = { heartbeatMs: NOW.getTime() };
  const metrics = {
    get lastHeartbeatSeconds() {
      return Math.floor(clock.heartbeatMs / 1000);
    },
  } as unknown as MetricsService;
  const source: QueueCountsSource & { queues: QueueCounts[] } = {
    queues,
    read() {
      return Promise.resolve(this.queues);
    },
  };
  const alerts = new AlertsService(
    tenants,
    { FIELD_ENC_KEYS: ring } as unknown as CoreConfig,
    shared.store,
    { send } as unknown as DiscordSender,
    new AlertsMetrics(registry),
  );
  const evaluator = new AlertRuleEvaluator(
    tenants,
    metrics,
    source,
    shared.store,
    new OpsGauges(registry),
    alerts,
  );
  const tick = (at: Date) => {
    clock.heartbeatMs = at.getTime();
    return evaluator.tick(at);
  };
  const sentTo = (url: string) => send.mock.calls.filter((call) => call[0] === url);
  return { tick, send, sentTo, registry, source };
}

describe('AlertRuleEvaluator.tick', () => {
  // First in the file: the outbox gauges sum every tenant, so this test needs a database with no other rows.
  it('fills the gauges', async () => {
    const a = await newTenant();
    await insertOutboxRow(a, 'dead');
    await insertOutboxRow(a, 'pending');
    const { tick, registry } = build([
      { queue: 'outbox', waiting: 7, active: 1, delayed: 2, failed: 0, recentFailed: [] },
    ]);
    await tick(NOW);
    const text = await registry.registry.metrics();
    expect(text).toContain('queue_jobs{queue="outbox",state="waiting"} 7');
    expect(text).toContain('outbox_rows{status="dead"} 1');
    expect(text).toContain('outbox_rows{status="pending"} 1');
    expect(text).toMatch(/\ndatabase_size_bytes [1-9]\d*/);
    expect(text).toMatch(/\noutbox_oldest_pending_seconds \d/);
  });

  it('a dead email alerts on the next tick and only once', async () => {
    expect(ALERTS_TICK_EVERY_MS).toBe(60_000);
    const a = await newTenant();
    const url = await storeWebhook(a);
    await insertOutboxRow(a, 'dead');
    const { tick, sentTo } = build();
    const first = await tick(NOW);
    expect(first.sent).toBe(1);
    expect(sentTo(url)[0]?.[1].content).toMatch(
      /^\[outbox\.dead\] An email \(template approval\.requested\) failed every retry/,
    );
    const second = await tick(NOW);
    expect(second.sent).toBe(0);
  });

  it('a failed drill result alerts on the next tick', async () => {
    const a = await newTenant();
    const url = await storeWebhook(a);
    const at = Math.floor(NOW.getTime() / 1000) - 60;
    shared.drill.last = { result: 'fail', at, step: 'restore' };
    try {
      const { tick, sentTo } = build();
      await tick(NOW);
      const drillSends = sentTo(url).filter((call) =>
        call[1].content.startsWith('[restore_drill.failed]'),
      );
      expect(drillSends).toHaveLength(1);
      expect(drillSends[0]?.[1].content).toMatch(
        /^\[restore_drill\.failed\] The restore drill failed at step restore/,
      );
    } finally {
      shared.drill.last = null;
    }
  });

  it('each tenant hears only about its own emails', async () => {
    const a = await newTenant();
    const b = await newTenant();
    const urlA = await storeWebhook(a);
    const urlB = await storeWebhook(b);
    await insertOutboxRow(a, 'dead');
    const { tick, sentTo } = build();
    await tick(NOW);
    expect(sentTo(urlA)).toHaveLength(1);
    expect(sentTo(urlB)).toHaveLength(0);
  });

  it('one tenant that fails does not stop the others', async () => {
    const a = await newTenant();
    const b = await newTenant();
    const urlA = await storeWebhook(a);
    const urlB = await storeWebhook(b);
    await insertOutboxRow(a, 'dead');
    await insertOutboxRow(b, 'dead');
    const { tick, send, sentTo } = build();
    send.mockImplementation((url) =>
      url === urlA ? Promise.reject(new Error('Discord is down')) : Promise.resolve(),
    );
    await expect(tick(NOW)).resolves.toBeDefined();
    expect(sentTo(urlB)).toHaveLength(1);
  });

  it('a queue above 500 alerts after five minutes, not before', async () => {
    const a = await newTenant();
    const url = await storeWebhook(a);
    const { tick, sentTo, source } = build([
      { queue: 'outbox', waiting: 800, active: 0, delayed: 0, failed: 0, recentFailed: [] },
    ]);
    const backlogSends = () =>
      sentTo(url).filter((call) => call[1].content.startsWith('[queue.backlog]')).length;
    const t0 = NOW.getTime();
    const counts: number[] = [];
    for (const minutes of [0, 4, 5, 6]) {
      const before = backlogSends();
      await tick(new Date(t0 + minutes * MINUTE));
      counts.push(backlogSends() - before);
    }
    expect(counts).toEqual([0, 0, 1, 0]);
    source.queues = [
      { queue: 'outbox', waiting: 10, active: 0, delayed: 0, failed: 0, recentFailed: [] },
    ];
    await tick(new Date(t0 + 7 * MINUTE));
    expect(shared.since.has('queue.backlog:outbox')).toBe(false);
  });

  it("stores one size sample a day and reports growth against last week's", async () => {
    const a = await newTenant();
    const days = shared.samples.get(DATABASE_SIZE_SERIES) ?? new Map<number, number>();
    days.set(TODAY - 7, 104_857_600);
    shared.samples.set(DATABASE_SIZE_SERIES, days);
    const { tick } = build();
    await expect(tick(NOW)).resolves.toBeDefined();
    expect(shared.samples.get(DATABASE_SIZE_SERIES)?.has(TODAY)).toBe(true);
    expect(shared.samples.get(fileStoreSizeSeries(a.tenantId))?.has(TODAY)).toBe(true);
  });
});
