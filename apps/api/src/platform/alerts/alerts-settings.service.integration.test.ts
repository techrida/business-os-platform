// AlertSettingsService (Settings > Alerts, X-G05) against a real Postgres: settings, organisations, audit trail. The
// outbound guard and the Discord post are fakes, so no test opens a network connection.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/alerts/alerts-settings.service.integration.test.ts
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { ALERT_RULE_LABELS, ALERT_RULES, type SettingKey } from '@bos/contracts';
import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import { type AppConfig, FieldKeyring } from '../config/config';
import { FieldCipher } from '../crypto/field-cipher';
import type { Db } from '../db/db.module';
import { systemActor, type TxScope, withTx } from '../db/tx';
import { OutboundCallError } from '../net/pinned-https';
import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import { SettingsService } from '../settings/settings.service';
import { readSettingAt } from '../settings/tenant-wide-settings';
import {
  ALERTS_AVATAR_FORMAT,
  ALERTS_MAIN_COMPANY,
  ALERTS_NO_KEYRING,
  ALERTS_TEST_CANNOT_OPEN,
  ALERTS_TEST_CONTENT,
  ALERTS_TEST_NO_WEBHOOK,
  ALERTS_TEST_NOT_PUBLIC,
  ALERTS_TEST_SERVER_NOT_PUBLIC,
  ALERTS_TEST_UNREACHABLE,
  ALERTS_WEBHOOK_FORMAT,
  ALERTS_WEBHOOK_NOT_PUBLIC,
  AlertSettingsService,
} from './alerts-settings.service';
import { type DiscordOutbound, DiscordSender } from './discord.sender';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const WEBHOOK = 'https://discord.com/api/webhooks/123/secret-token';
const DISCORD_TARGET = { hostname: 'discord.com', address: '162.159.128.233' };

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
const testCipherRing = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
const testCipher = new FieldCipher(testCipherRing);
const actor = systemActor('test');

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

async function newTenant(): Promise<TxScope> {
  const t = await createTenantWithEntity(appPool);
  return { tenantId: t.tenantId, organizationId: t.organizationId };
}

/** The name of the tenant's default entity, read with the owner pool. */
async function orgName(scope: TxScope): Promise<string> {
  const { rows } = await ownerPool.query<{ name: string }>(
    'SELECT name FROM app.organizations WHERE tenant_id = $1 AND is_default LIMIT 1',
    [scope.tenantId],
  );
  return rows[0]?.name ?? '';
}

function stored<K extends SettingKey>(scope: TxScope, key: K) {
  return withTx(db, scope, actor, (tx) => readSettingAt(tx, scope, key));
}

function build(config: Record<string, unknown> = { FIELD_ENC_KEYS: testCipherRing }) {
  const guard = vi.fn<DiscordOutbound['guard']>(() => Promise.resolve(DISCORD_TARGET));
  const post = vi.fn<DiscordOutbound['post']>(() => Promise.resolve({ status: 204, bodyText: '' }));
  const outbound: DiscordOutbound = { guard, post };
  const service = new AlertSettingsService(
    db,
    new SettingsService(db),
    new AuditService(db),
    config as unknown as AppConfig,
    outbound,
    new DiscordSender(outbound),
  );
  return { service, guard, post };
}

/** The JSON body of the n-th post. */
function postedBody(post: ReturnType<typeof build>['post'], n = 0): Record<string, unknown> {
  const call = post.mock.calls[n];
  if (call === undefined) throw new Error(`no post number ${n}`);
  return JSON.parse(call[2]) as Record<string, unknown>;
}

describe('reading alert settings', () => {
  it('reads the defaults and lists every rule with its label', async () => {
    const scope = await newTenant();
    const { service } = build();
    await expect(service.getSettings(scope, actor)).resolves.toEqual({
      webhookSet: false,
      webhookSource: 'none',
      botName: 'Business OS',
      botNameShown: `${await orgName(scope)} OS Bot`,
      botAvatarUrl: '',
      botAvatarShown: null,
      mutedRules: [],
      rules: ALERT_RULES.map((key) => ({ key, label: ALERT_RULE_LABELS[key] })),
    });
  });
});
describe('saving a sealed webhook', () => {
  it('stores the webhook sealed and never returns it', async () => {
    const scope = await newTenant();
    const { service, guard } = build();
    const answer = await service.updateSettings(scope, actor, { webhookUrl: `  ${WEBHOOK}  ` });

    expect(answer.webhookSet).toBe(true);
    expect(JSON.stringify(answer)).not.toContain('secret-token');
    expect(JSON.stringify(answer)).not.toContain('discord.com');

    const { value } = await stored(scope, 'alerts.discord_webhook');
    expect(value).not.toContain('secret-token');
    expect(testCipher.decrypt(Buffer.from(value, 'base64'), 'alerts.discord_webhook')).toBe(
      WEBHOOK,
    );

    const { rows } = await ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.audit_events e WHERE e::text LIKE '%secret-token%'`,
    );
    expect(rows[0]?.n).toBe(0);

    expect(guard).toHaveBeenCalledTimes(1);
    expect(guard).toHaveBeenCalledWith(WEBHOOK);
  });
});
describe('clearing and keeping alert settings', () => {
  it('null clears the webhook, a missing field keeps it, and muted rules are stored', async () => {
    const scope = await newTenant();
    const { service } = build();
    await service.updateSettings(scope, actor, { webhookUrl: WEBHOOK });

    const kept = await service.updateSettings(scope, actor, {
      botName: 'Ops bot',
      mutedRules: ['queue.backlog', 'queue.backlog'],
    });
    expect(kept).toMatchObject({
      webhookSet: true,
      botName: 'Ops bot',
      mutedRules: ['queue.backlog'],
    });

    const cleared = await service.updateSettings(scope, actor, { webhookUrl: null });
    expect(cleared.webhookSet).toBe(false);
    expect((await stored(scope, 'alerts.discord_webhook')).value).toBe('');
  });
});
describe('refused alert settings', () => {
  it.each([
    [{ webhookUrl: 'http://discord.com/x' }, 400, ALERTS_WEBHOOK_FORMAT],
    [{ webhookUrl: 'https://' + 'a'.repeat(1000) }, 400, ALERTS_WEBHOOK_FORMAT],
    [{ botName: '' }, 400, 'Invalid alert settings: botName'],
    [{ mutedRules: ['nope'] }, 400, 'Invalid alert settings: mutedRules.0'],
    [{ webhookUrl: 'https://10.0.0.5/hook' }, 400, ALERTS_WEBHOOK_NOT_PUBLIC],
  ])('refuses a bad body or address and writes nothing: %j', async (body, status, message) => {
    const scope = await newTenant();
    const { service, guard } = build();
    guard.mockRejectedValue(
      new OutboundUrlRefusedError(
        'outbound URL refused: the host resolves to a non-public address',
      ),
    );
    const error: unknown = await service
      .updateSettings(scope, actor, body)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status, message });
    for (const key of [
      'alerts.discord_webhook',
      'alerts.bot_name',
      'alerts.muted_rules',
    ] as const) {
      expect((await stored(scope, key)).version).toBeNull();
    }
  });

  it('measures the address it would seal, not the typed one', async () => {
    const scope = await newTenant();
    const { service, guard } = build();
    // 435 characters typed; each é becomes %C3%A9, so the normalised address is over 2000.
    const typed = 'https://discord.com/api/webhooks/1/' + 'é'.repeat(400);
    expect(typed.length).toBeLessThan(1000);
    expect(new URL(typed).href.length).toBeGreaterThan(2000);

    const error: unknown = await service
      .updateSettings(scope, actor, { webhookUrl: typed })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 400, message: ALERTS_WEBHOOK_FORMAT });
    expect(guard).not.toHaveBeenCalled();
    expect((await stored(scope, 'alerts.discord_webhook')).version).toBeNull();
  });
});
describe('alert settings from a subsidiary', () => {
  it('a subsidiary cannot change alert settings', async () => {
    const home = await newTenant();
    const otherEntityId = randomUUID();
    await withTx(db, home, actor, (tx) =>
      tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
            VALUES (${otherEntityId}, ${home.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                    ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
      ),
    );
    const subsidiary: TxScope = { tenantId: home.tenantId, organizationId: otherEntityId };
    const { service } = build();

    const error: unknown = await service
      .updateSettings(subsidiary, actor, { botName: 'X' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      message: ALERTS_MAIN_COMPANY,
    });
    expect((await stored(home, 'alerts.bot_name')).version).toBeNull();

    await expect(service.getSettings(subsidiary, actor)).resolves.toMatchObject({
      botName: 'Business OS',
    });
  });
});
describe('saving a webhook without a keyring', () => {
  it('without a keyring a webhook is refused with 503 and the rest still saves', async () => {
    const scope = await newTenant();
    const { service } = build({ FIELD_ENC_KEYS: undefined });
    const error: unknown = await service
      .updateSettings(scope, actor, { webhookUrl: 'https://discord.com/api/webhooks/1/a' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error).toMatchObject({ message: ALERTS_NO_KEYRING });

    await expect(service.updateSettings(scope, actor, { botName: 'Ops' })).resolves.toMatchObject({
      botName: 'Ops',
    });
  });
});
describe('the test alert', () => {
  type Built = ReturnType<typeof build>;
  const outcomes: Array<
    [
      name: string,
      arrange: (scope: TxScope, built: Built) => Promise<void>,
      expected: { ok: boolean; error: string | null },
      check?: (scope: TxScope, built: Built) => Promise<void>,
    ]
  > = [
    [
      'no webhook',
      () => Promise.resolve(),
      { ok: false, error: ALERTS_TEST_NO_WEBHOOK },
      (_scope, { post }) => {
        expect(post).not.toHaveBeenCalled();
        return Promise.resolve();
      },
    ],
    [
      'delivered, even with every rule muted',
      async (scope, { service }) => {
        await service.updateSettings(scope, actor, {
          webhookUrl: WEBHOOK,
          mutedRules: [...ALERT_RULES],
        });
      },
      { ok: true, error: null },
      async (scope, { post }) => {
        expect(post).toHaveBeenCalledTimes(1);
        const body = postedBody(post);
        expect(body.username).toBe(`${await orgName(scope)} OS Bot`);
        expect(body.content).toBe(ALERTS_TEST_CONTENT);
        expect(body).not.toHaveProperty('avatar_url');
      },
    ],
    [
      'Discord answers 404',
      async (scope, { service, post }) => {
        await service.updateSettings(scope, actor, { webhookUrl: WEBHOOK });
        post.mockResolvedValue({ status: 404, bodyText: 'Unknown Webhook' });
      },
      { ok: false, error: 'Discord answered 404.' },
    ],
    [
      'the call times out',
      async (scope, { service, post }) => {
        await service.updateSettings(scope, actor, { webhookUrl: WEBHOOK });
        post.mockRejectedValue(new OutboundCallError('outbound call timed out'));
      },
      { ok: false, error: ALERTS_TEST_UNREACHABLE },
    ],
    [
      'the address is no longer public',
      async (scope, { service, guard }) => {
        await service.updateSettings(scope, actor, { webhookUrl: WEBHOOK });
        guard.mockRejectedValue(new OutboundUrlRefusedError('outbound URL refused'));
      },
      { ok: false, error: ALERTS_TEST_NOT_PUBLIC },
    ],
    [
      'the stored value cannot be opened',
      async (scope) => {
        await withTx(db, scope, actor, (tx) =>
          new SettingsService(db).set(
            tx,
            'alerts.discord_webhook',
            Buffer.from('v1:zz:a:b:c').toString('base64'),
          ),
        );
      },
      { ok: false, error: ALERTS_TEST_CANNOT_OPEN },
    ],
  ];

  it.each(outcomes)(
    'the test alert reports each outcome and writes one audit row per press: %s',
    async (_name, arrange, expected, check) => {
      const scope = await newTenant();
      const built = build();
      await arrange(scope, built);

      await expect(built.service.sendTest(scope, actor)).resolves.toEqual(expected);
      await check?.(scope, built);

      const { rows } = await ownerPool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit.audit_events
          WHERE tenant_id = $1::uuid AND action = 'alerts.test' AND entity_type = 'alert_settings'
            AND entity_id::text = $2`,
        [scope.tenantId, scope.tenantId],
      );
      expect(rows[0]?.n).toBe(1);
      const leaks = await ownerPool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit.audit_events e
          WHERE e.tenant_id = $1::uuid AND e::text LIKE '%secret-token%'`,
        [scope.tenantId],
      );
      expect(leaks.rows[0]?.n).toBe(0);
    },
  );
});
describe('the bot picture', () => {
  it('saves a bot picture, clears it, and refuses one that is not https', async () => {
    const scope = await newTenant();
    const { service, post } = build();
    await service.updateSettings(scope, actor, { webhookUrl: WEBHOOK });

    await expect(
      service.updateSettings(scope, actor, { botAvatarUrl: ' https://cdn.example/bot.png ' }),
    ).resolves.toMatchObject({
      botAvatarUrl: 'https://cdn.example/bot.png',
      botAvatarShown: 'https://cdn.example/bot.png',
    });
    await expect(service.sendTest(scope, actor)).resolves.toEqual({ ok: true, error: null });
    expect(postedBody(post).avatar_url).toBe('https://cdn.example/bot.png');

    await expect(service.updateSettings(scope, actor, { botAvatarUrl: '' })).resolves.toMatchObject(
      {
        botAvatarUrl: '',
        botAvatarShown: null,
      },
    );

    const error: unknown = await service
      .updateSettings(scope, actor, { botAvatarUrl: 'http://cdn.example/bot.png' })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 400, message: ALERTS_AVATAR_FORMAT });
    expect((await stored(scope, 'alerts.bot_avatar_url')).value).toBe('');
  });
});
describe('the server webhook', () => {
  it('shows and uses the server webhook while none is saved', async () => {
    const scope = await newTenant();
    const { service, post } = build({
      FIELD_ENC_KEYS: testCipherRing,
      BOS_ALERTS_DISCORD_WEBHOOK_URL: 'https://192.0.2.20/api/webhooks/9/env-token',
    });

    const answer = await service.getSettings(scope, actor);
    expect(answer).toMatchObject({ webhookSet: false, webhookSource: 'environment' });
    expect(JSON.stringify(answer)).not.toContain('env-token');

    await expect(service.sendTest(scope, actor)).resolves.toEqual({ ok: true, error: null });
    expect(post.mock.calls[0]?.[1].href).toBe('https://192.0.2.20/api/webhooks/9/env-token');

    const saved = await service.updateSettings(scope, actor, { webhookUrl: WEBHOOK });
    expect(saved.webhookSource).toBe('settings');
    await expect(service.sendTest(scope, actor)).resolves.toEqual({ ok: true, error: null });
    expect(post.mock.calls[1]?.[1].href).toBe(WEBHOOK);
  });

  it('a refused server webhook is not called saved', async () => {
    const scope = await newTenant();
    const { service, guard } = build({
      FIELD_ENC_KEYS: testCipherRing,
      BOS_ALERTS_DISCORD_WEBHOOK_URL: 'https://10.0.0.9/api/webhooks/9/env-token',
    });
    guard.mockRejectedValue(new OutboundUrlRefusedError('outbound URL refused'));
    const result = await service.sendTest(scope, actor);
    expect(result).toEqual({ ok: false, error: ALERTS_TEST_SERVER_NOT_PUBLIC });
    expect(result.error).not.toMatch(/saved/i);
  });
});
