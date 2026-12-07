// AlertsService.raise against a real Postgres (settings, organisations) with an in-memory store and a fake sender.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/alerts/alerts.service.integration.test.ts
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import type { SettingKey } from '@bos/contracts';
import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { type CoreConfig, FieldKeyring } from '../config/config';
import { FieldCipher } from '../crypto/field-cipher';
import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, type TxScope, withTx } from '../db/tx';
import { MetricsService } from '../obs/metrics.service';
import { SettingsService } from '../settings/settings.service';
import { AlertsMetrics } from './alerts.metrics';
import { AlertsService } from './alerts.service';
import type { AlertsStore } from './alerts.store';
import { DiscordSendError, type DiscordSender } from './discord.sender';

const WEBHOOK = 'https://discord.example/api/webhooks/1/secret-token';
const ENV_WEBHOOK = 'https://discord.example/api/webhooks/9/env-token';

/** The nine AlertsStore methods over in-memory maps. */
function fakeStore() {
  const claims = new Set<string>();
  const since = new Map<string, number>();
  const samples = new Map<string, Map<number, number>>();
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
    restoreDrillLast: () => Promise.resolve(null),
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
  return { claims, store: store as unknown as AlertsStore };
}

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let tenants: TenantRunner;
const ring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
const cipher = new FieldCipher(ring);

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  tenants = new TenantRunner(db);
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

async function newTenant(name?: string): Promise<TxScope> {
  const t = await createTenantWithEntity(appPool, name === undefined ? {} : { name });
  return { tenantId: t.tenantId, organizationId: t.organizationId };
}

function storeSetting(scope: TxScope, key: SettingKey, value: unknown) {
  return withTx(db, scope, systemActor('test'), (tx) =>
    new SettingsService(db).set(tx, key, value),
  );
}

function storeWebhook(scope: TxScope, url: string) {
  return storeSetting(
    scope,
    'alerts.discord_webhook',
    cipher.encrypt(url, 'alerts.discord_webhook').toString('base64'),
  );
}

function build(
  config: Partial<Record<'FIELD_ENC_KEYS' | 'BOS_ALERTS_DISCORD_WEBHOOK_URL', unknown>> = {
    FIELD_ENC_KEYS: ring,
  },
) {
  const { claims, store } = fakeStore();
  const send = vi.fn<DiscordSender['send']>(() => Promise.resolve());
  const metrics = new MetricsService();
  const service = new AlertsService(
    tenants,
    config as unknown as CoreConfig,
    store,
    { send } as unknown as DiscordSender,
    new AlertsMetrics(metrics),
  );
  return { service, send, claims, metrics };
}

describe('AlertsService.raise', () => {
  it('sends an alert with the stored bot name and counts it', async () => {
    const a = await newTenant();
    await storeWebhook(a, WEBHOOK);
    await storeSetting(a, 'alerts.bot_name', 'Ops Bot');
    const { service, send, metrics } = build();
    await expect(
      service.raise(a, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd1' }),
    ).resolves.toEqual({ sent: true });
    expect(send).toHaveBeenCalledWith(WEBHOOK, { username: 'Ops Bot', content: '[outbox.dead] m' });
    expect(await metrics.registry.metrics()).toContain('alerts_sent_total{rule="outbox.dead"} 1');
  });

  it('the same occurrence is sent once', async () => {
    const a = await newTenant();
    await storeWebhook(a, WEBHOOK);
    const { service, send } = build();
    const alert = { rule: 'outbox.dead', message: 'm', dedupeKey: 'd1' } as const;
    expect(await service.raise(a, alert)).toEqual({ sent: true });
    expect(await service.raise(a, alert)).toEqual({ sent: false });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('a muted rule is not sent and takes no claim', async () => {
    const a = await newTenant();
    await storeWebhook(a, WEBHOOK);
    await storeSetting(a, 'alerts.muted_rules', ['outbox.dead']);
    const { service, send, claims } = build();
    expect(await service.raise(a, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd1' })).toEqual({
      sent: false,
    });
    expect(send).not.toHaveBeenCalled();
    expect(claims.size).toBe(0);
  });

  it('nothing is sent when no webhook is stored and none is in the environment', async () => {
    const a = await newTenant();
    const { service, send } = build();
    expect(await service.raise(a, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd1' })).toEqual({
      sent: false,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('a failed send releases the occurrence and never throws', async () => {
    const a = await newTenant();
    await storeWebhook(a, WEBHOOK);
    const { service, send } = build();
    send.mockRejectedValueOnce(new DiscordSendError('Discord answered 500'));
    const alert = { rule: 'outbox.dead', message: 'm', dedupeKey: 'd1' } as const;
    await expect(service.raise(a, alert)).resolves.toEqual({ sent: false });
    await expect(service.raise(a, alert)).resolves.toEqual({ sent: true });
  });

  it('a webhook that cannot be opened sends nothing and never throws', async () => {
    const a = await newTenant();
    await storeSetting(a, 'alerts.discord_webhook', 'not-sealed');
    const sealedBad = build();
    await expect(
      sealedBad.service.raise(a, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd1' }),
    ).resolves.toEqual({ sent: false });
    expect(sealedBad.send).not.toHaveBeenCalled();

    const b = await newTenant();
    await storeWebhook(b, WEBHOOK);
    const noKeyring = build({});
    await expect(
      noKeyring.service.raise(b, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd1' }),
    ).resolves.toEqual({ sent: false });
    expect(noKeyring.send).not.toHaveBeenCalled();
  });

  it("a caller in another entity of the tenant uses the tenant's webhook", async () => {
    const a = await newTenant();
    await storeWebhook(a, WEBHOOK);
    const otherEntityId = randomUUID();
    await withTx(db, a, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
            VALUES (${otherEntityId}, ${a.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                    ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
      ),
    );
    const { service } = build();
    await expect(
      service.raise(
        { tenantId: a.tenantId, organizationId: otherEntityId },
        { rule: 'outbox.dead', message: 'm', dedupeKey: 'd1' },
      ),
    ).resolves.toEqual({ sent: true });
  });

  it("tenant B's alert never goes to tenant A's webhook", async () => {
    const a = await newTenant();
    const b = await newTenant();
    await storeWebhook(a, WEBHOOK);
    const { service, send } = build();
    expect(await service.raise(b, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd1' })).toEqual({
      sent: false,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('adds the correlation id and cuts a long message', async () => {
    const a = await newTenant();
    await storeWebhook(a, WEBHOOK);
    const { service, send } = build();
    await service.raise(a, {
      rule: 'queue.failed',
      message: 'x'.repeat(3_000),
      dedupeKey: 'd9',
      correlationId: 'sys-abc',
    });
    const content = send.mock.calls[0]?.[1].content ?? '';
    expect(content.startsWith('[queue.failed]')).toBe(true);
    expect(content.split('x').length - 1).toBe(1_500);
    expect(content.endsWith('(ref sys-abc)')).toBe(true);
  });

  it('uses the environment webhook when none is stored', async () => {
    const a = await newTenant();
    const { service, send } = build({
      FIELD_ENC_KEYS: ring,
      BOS_ALERTS_DISCORD_WEBHOOK_URL: ENV_WEBHOOK,
    });
    expect(await service.raise(a, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd10' })).toEqual(
      {
        sent: true,
      },
    );
    expect(send.mock.calls[0]?.[0]).toBe(ENV_WEBHOOK);
  });

  it('a stored webhook overrides the environment webhook', async () => {
    const a = await newTenant();
    await storeWebhook(a, WEBHOOK);
    const { service, send } = build({
      FIELD_ENC_KEYS: ring,
      BOS_ALERTS_DISCORD_WEBHOOK_URL: ENV_WEBHOOK,
    });
    await service.raise(a, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd11' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toBe(WEBHOOK);
  });

  it('names the bot after the organisation while the bot name is the default', async () => {
    const c = await newTenant('Acme');
    await storeWebhook(c, WEBHOOK);
    const { service, send } = build();
    await service.raise(c, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd12' });
    expect(send.mock.calls[0]?.[1].username).toBe('Acme OS Bot');
    await storeSetting(c, 'alerts.bot_name', 'Business OS');
    await service.raise(c, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd12b' });
    expect(send.mock.calls[1]?.[1].username).toBe('Acme OS Bot');
  });

  it('the environment webhook works without a keyring', async () => {
    const a = await newTenant();
    const error = vi.spyOn(Logger.prototype, 'error');
    const { service } = build({ BOS_ALERTS_DISCORD_WEBHOOK_URL: ENV_WEBHOOK });
    expect(await service.raise(a, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd13' })).toEqual(
      {
        sent: true,
      },
    );
    expect(error.mock.calls.map((call) => String(call[0])).join('\n')).not.toContain(
      'FIELD_ENC_KEYS',
    );
  });

  it('an alert carries the saved bot picture', async () => {
    const a = await newTenant();
    await storeWebhook(a, WEBHOOK);
    await storeSetting(a, 'alerts.bot_avatar_url', 'https://cdn.example/bot.png');
    const { service, send } = build();
    await service.raise(a, { rule: 'outbox.dead', message: 'm', dedupeKey: 'd14' });
    expect(send.mock.calls[0]?.[1].avatarUrl).toBe('https://cdn.example/bot.png');
  });
});
