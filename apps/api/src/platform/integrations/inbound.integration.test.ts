// Integration test for inbound messages (unit X-S06): a real Postgres from Testcontainers (needs Docker), the echo
// adapter, the inbound controller, the owner lookup on the bos_system pool and the service built by hand. Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/integrations/inbound.integration.test.ts
//
// What must hold: a signed message is accepted and logged once; a bad signature is 401; a replay is 409 and changes
// nothing; an unknown adapter or connection, or a disabled one, is 404; the owner is found only through SYSTEM_DB.
import 'reflect-metadata';

import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import { createStaffUser, createTenantWithEntity, integrationConnections } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  ConflictException,
  NotFoundException,
  type RawBodyRequest,
  UnauthorizedException,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import { type CoreConfig, FieldKeyring } from '../config/config';
import type { Db, DbTransaction } from '../db/db.module';
import type { SystemDb } from '../db/system-db';
import { TenantRunner } from '../db/tenant-run';
import { runUnscoped } from '../db/tenant-scope';
import { systemActor, type TxScope, withTx } from '../db/tx';
import type { IntegrationAdapter } from './adapter';
import { AdapterRegistry } from './adapter-registry';
import {
  ECHO_MESSAGE_ID_HEADER,
  ECHO_SIGNATURE_HEADER,
  echoAdapter,
} from './adapters/echo.adapter';
import { InboundOwnerLookup } from './inbound-owner.lookup';
import { IntegrationSecrets } from './integration-secrets';
import { IntegrationsInboundController } from './integrations-inbound.controller';
import { IntegrationsService } from './integrations.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'echo-secret-value-1234567890';

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let systemPool: Pool;
let db: Db;
let systemDb: SystemDb;
let service: IntegrationsService;
let lookup: InboundOwnerLookup;
let controller: IntegrationsInboundController;

interface Who {
  scope: TxScope;
  userId: string;
}

const actor = systemActor('integrations-inbound-test');
const inTx = <T>(who: Who, fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(db, who.scope, actor, fn);

async function newTenant(): Promise<Who> {
  const t = await createTenantWithEntity(appPool);
  const scope = { tenantId: t.tenantId, organizationId: t.organizationId };
  const { userId } = await createStaffUser(appPool, { ...t, roleKeys: ['founder'] });
  return { scope, userId };
}

async function activeConnection(who: Who): Promise<string> {
  const c = await inTx(who, (tx) =>
    service.createConnection(
      tx,
      {
        adapterKey: 'echo',
        name: `Echo ${randomUUID()}`,
        config: {},
        credentials: { secret: SECRET },
      },
      who.userId,
    ),
  );
  await service.testConnection(who.scope, actor, c.id);
  return c.id;
}

function signed(body: string, id: string, secret = SECRET) {
  const rawBody = Buffer.from(body);
  return {
    rawBody,
    headers: {
      [ECHO_SIGNATURE_HEADER]: createHmac('sha256', secret)
        .update(`${Buffer.byteLength(id)}:${id}.`)
        .update(rawBody)
        .digest('hex'),
      [ECHO_MESSAGE_ID_HEADER]: id,
    },
  };
}

const asRequest = (message: { rawBody: Buffer; headers: Record<string, string> }) =>
  ({
    rawBody: message.rawBody,
    headers: message.headers,
  }) as unknown as RawBodyRequest<IncomingMessage>;

async function inboundRows(connectionId: string) {
  const { rows } = await ownerPool.query(
    `SELECT * FROM app.integration_calls WHERE connection_id = $1 AND direction = 'in'`,
    [connectionId],
  );
  return rows as Record<string, unknown>[];
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
  db = drizzle({ client: appPool });
  systemDb = drizzle({ client: systemPool });
  const tenants = new TenantRunner(db, systemDb);
  const keyring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
  const secrets = new IntegrationSecrets({ FIELD_ENC_KEYS: keyring } as unknown as CoreConfig);
  const registry = new AdapterRegistry();
  registry.register(echoAdapter);
  service = new IntegrationsService(db, tenants, registry, secrets, new AuditService(db));
  lookup = new InboundOwnerLookup(systemDb);
  controller = new IntegrationsInboundController(registry, lookup, service);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await systemPool?.end();
  await testDb?.drop();
});

describe('inbound messages', () => {
  it('I1 a signed message is accepted and logged once', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    await expect(lookup.find(connectionId, 'echo')).resolves.toEqual(a.scope);
    await expect(
      service.receiveInbound(a.scope, echoAdapter, connectionId, signed('{"x":1}', 'm1')),
    ).resolves.toBeUndefined();
    const rows = await inboundRows(connectionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'succeeded',
      idempotency_key: 'm1',
      operation: 'inbound',
      attempts: 1,
      request_summary: { keys: ['x'] },
    });
    // The route does the same end to end.
    await controller.receive('echo', connectionId, asRequest(signed('{"y":2}', 'm2')));
    expect(await inboundRows(connectionId)).toHaveLength(2);
  });

  it('I2 a bad signature is 401', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    await expect(
      service.receiveInbound(
        a.scope,
        echoAdapter,
        connectionId,
        signed('{"x":1}', 'm1', 'another-secret-value-123'),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await inboundRows(connectionId)).toHaveLength(0);
  });

  it('I3 a replayed message is 409 and changes nothing', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    const message = signed('{"x":1}', 'm1');
    await service.receiveInbound(a.scope, echoAdapter, connectionId, message);
    const replay = service.receiveInbound(a.scope, echoAdapter, connectionId, message);
    await expect(replay).rejects.toBeInstanceOf(ConflictException);
    await expect(replay).rejects.toThrow('This message was already received.');
    // A new id on the same signed body does not get past the signature (L3 review).
    const renamed = { ...message, headers: { ...message.headers, [ECHO_MESSAGE_ID_HEADER]: 'm2' } };
    await expect(
      service.receiveInbound(a.scope, echoAdapter, connectionId, renamed),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await inboundRows(connectionId)).toHaveLength(1);
  });

  it('I6 a connection disabled or edited while the message was verified takes nothing (L3 review)', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    let during: (() => Promise<void>) | undefined;
    const slow: IntegrationAdapter = {
      ...echoAdapter,
      inbound: {
        ...echoAdapter.inbound!,
        verify: async (request, credentials) => {
          await during?.();
          return echoAdapter.inbound!.verify(request, credentials);
        },
      },
    };
    during = () =>
      inTx(a, (tx) =>
        service.updateConnection(tx, connectionId, { version: 1, name: 'Renamed' }),
      ).then(() => undefined);
    await expect(
      service.receiveInbound(a.scope, slow, connectionId, signed('{"x":1}', 'm1')),
    ).rejects.toBeInstanceOf(ConflictException);
    during = () =>
      inTx(a, (tx) =>
        service.updateConnection(tx, connectionId, { version: 2, status: 'disabled' }),
      ).then(() => undefined);
    await expect(
      service.receiveInbound(a.scope, slow, connectionId, signed('{"x":1}', 'm2')),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(await inboundRows(connectionId)).toHaveLength(0);
  });

  it('I4 unknown adapter, unknown or disabled connection is 404', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    const message = asRequest(signed('{"x":1}', 'm1'));
    await expect(controller.receive('nope', connectionId, message)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(controller.receive('echo', randomUUID(), message)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await inTx(a, (tx) =>
      service.updateConnection(tx, connectionId, { version: 1, status: 'disabled' }),
    );
    await expect(controller.receive('echo', connectionId, message)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(await inboundRows(connectionId)).toHaveLength(0);
  });

  it('I5 the owner lookup finds a connection of another tenant only through SYSTEM_DB', async () => {
    await newTenant();
    const b = await newTenant();
    const connectionId = await activeConnection(b);
    await expect(lookup.find(connectionId, 'echo')).resolves.toEqual(b.scope);
    await expect(lookup.find(connectionId, 'other')).resolves.toBeNull();
    const fromApp = await runUnscoped(
      'I5 proves the app role sees nothing without a tenant',
      async () =>
        await db
          .select({ id: integrationConnections.id })
          .from(integrationConnections)
          .where(eq(integrationConnections.id, connectionId)),
    );
    expect(fromApp).toEqual([]);
  });
});
