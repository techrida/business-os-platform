// ApiClientsService against a real Postgres (X-S08 8g, 8h) with a fake ZITADEL client.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/api-clients/api-clients.service.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { CreateApiClientBody } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import type { AppConfig } from '../config/config';
import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { type Actor, type TxScope, withTx } from '../db/tx';
import { SqlUsersStore } from '../users/users.store';
import type { ZitadelAdminClient } from '../users/zitadel-admin.client';
import { ApiClientsService } from './api-clients.service';
import type { RequestLimiter } from './request-limiter';

const SECRET = 'secret-value-xyz-123';
const config = {
  OIDC_ISSUER: 'https://auth.example.test/',
  OIDC_AUDIENCE: 'proj-1',
} as unknown as AppConfig;

let testDb: TestDatabase;
let appPool: Pool;
let owner: Pool;
let db: Db;
let tenants: TenantRunner;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
  tenants = new TenantRunner(db);
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await owner?.end();
  await testDb?.drop();
});

/** ZITADEL user ids are unique across the whole database, so each test's machine ids carry its own suffix. */
function fakeZitadel(machineIds: string[]) {
  const createMachineUser = vi.fn();
  for (const id of machineIds) createMachineUser.mockResolvedValueOnce(id);
  return {
    createMachineUser,
    addSecret: vi.fn().mockResolvedValue(SECRET),
    deleteUser: vi.fn().mockResolvedValue(undefined),
    deactivateUser: vi.fn().mockResolvedValue(undefined),
  };
}

interface World {
  scope: TxScope;
  actor: Actor;
  founderId: string;
  zitadel: ReturnType<typeof fakeZitadel>;
  service: ApiClientsService;
  machineId: string;
}

async function world(machineIds = [`zit-machine-1-${randomUUID()}`]): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const { userId: founderId } = await createStaffUser(appPool, {
    tenantId,
    organizationId,
    idpOrgId,
    roleKeys: ['founder'],
  });
  const zitadel = fakeZitadel(machineIds);
  const service = new ApiClientsService(
    db,
    tenants,
    new SqlUsersStore(db),
    zitadel as unknown as ZitadelAdminClient,
    new AuditService(db),
    { hit: vi.fn() } as unknown as RequestLimiter,
    config,
    ['crm.lead.write'],
  );
  return {
    scope: { tenantId, organizationId },
    actor: { kind: 'user', id: founderId, correlationId: `api-clients-test-${randomUUID()}` },
    founderId,
    zitadel,
    service,
    machineId: machineIds[0] ?? '',
  };
}

const body = (over: Partial<CreateApiClientBody> = {}): CreateApiClientBody => ({
  name: 'Website leads',
  permissionKeys: ['crm.lead.write'],
  expiresAt: null,
  ...over,
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
}

const ruleOf = (e: unknown) =>
  ((e as HttpException).getResponse() as { details: { rule: string } }).details.rule;

async function authzVersion(tenantId: string): Promise<number> {
  const { rows } = await owner.query<{ version: string }>(
    'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
    [tenantId],
  );
  return Number(rows[0]?.version ?? 0);
}

describe('create', () => {
  it('S1 create makes a hidden machine user and an active client, and returns the secret once', async () => {
    const w = await world();
    const created = await w.service.create(w.scope, w.actor, randomUUID(), body());

    expect(created.token).toBe(SECRET);
    expect(created.clientId).toBe(`bos-api-${created.client.id}`);
    expect(created.tokenUrl).toBe('https://auth.example.test/oauth/v2/token');
    expect(created.scope.split(' ')).toContain('urn:zitadel:iam:org:project:id:proj-1:aud');
    expect(created.client).toMatchObject({
      name: 'Website leads',
      permissionKeys: ['crm.lead.write'],
      status: 'active',
      requestsPerMinute: 60,
      requestsPerDay: 10000,
    });
    expect(w.zitadel.createMachineUser).toHaveBeenCalledWith(
      expect.any(String),
      `bos-api-${created.client.id}`,
      'Website leads',
    );

    const { rows: users } = await owner.query<{ hidden_reason: string; email: string | null }>(
      `SELECT u.hidden_reason, u.email FROM app.api_clients c JOIN app.users u ON u.id = c.user_id
        WHERE c.id = $1`,
      [created.client.id],
    );
    expect(users).toEqual([{ hidden_reason: 'service_account', email: null }]);

    const { rows: leaks } = await owner.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM app.idempotency_keys k WHERE k.tenant_id = $1 AND k::text LIKE $2)
            + (SELECT count(*) FROM audit.audit_events e WHERE e.tenant_id = $1 AND e::text LIKE $2) AS n`,
      [w.scope.tenantId, `%${SECRET}%`],
    );
    expect(Number(leaks[0]?.n)).toBe(0);
    const { rows: issued } = await owner.query<{ n: string }>(
      `SELECT count(*) AS n FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'api_clients.token_issued' AND entity_id = $2`,
      [w.scope.tenantId, created.client.id],
    );
    expect(Number(issued[0]?.n)).toBe(1);
  });

  it('S2 a key outside the allowed list or a past expiry is 422', async () => {
    const w = await world();
    const unknown = await rejection(
      w.service.create(
        w.scope,
        w.actor,
        randomUUID(),
        body({ permissionKeys: ['admin.users.read'] }),
      ),
    );
    expect(unknown).toBeInstanceOf(UnprocessableEntityException);
    expect(ruleOf(unknown)).toBe('unknown_permission');

    const past = await rejection(
      w.service.create(
        w.scope,
        w.actor,
        randomUUID(),
        body({ expiresAt: new Date(Date.now() - 60_000).toISOString() }),
      ),
    );
    expect(past).toBeInstanceOf(UnprocessableEntityException);
    expect(ruleOf(past)).toBe('expires_in_past');
    expect(w.zitadel.createMachineUser).not.toHaveBeenCalled();
  });

  it('S3 the same Idempotency-Key twice is 409 and the second machine user is deleted', async () => {
    const suffix = randomUUID();
    const w = await world([`zit-machine-1-${suffix}`, `zit-machine-2-${suffix}`]);
    const key = randomUUID();
    await w.service.create(w.scope, w.actor, key, body());
    const second = await rejection(w.service.create(w.scope, w.actor, key, body()));

    expect(second).toBeInstanceOf(ConflictException);
    expect((second as ConflictException).getResponse()).toMatchObject({
      message:
        'This API client was already created. Its secret is shown only once: revoke it and create a new one if the secret was lost.',
    });
    expect(w.zitadel.deleteUser).toHaveBeenCalledTimes(1);
    expect(w.zitadel.deleteUser).toHaveBeenCalledWith(`zit-machine-2-${suffix}`);
    const { rows } = await owner.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.api_clients WHERE tenant_id = $1',
      [w.scope.tenantId],
    );
    expect(Number(rows[0]?.n)).toBe(1);
  });

  it('S6 a ZITADEL failure is 503 and leaves nothing behind', async () => {
    const w = await world();
    w.zitadel.addSecret.mockRejectedValueOnce(new Error('zitadel down'));
    const failed = await rejection(w.service.create(w.scope, w.actor, randomUUID(), body()));

    expect(failed).toBeInstanceOf(ServiceUnavailableException);
    expect(w.zitadel.deleteUser).toHaveBeenCalledWith(w.machineId);
    const { rows } = await owner.query<{ users: string; clients: string }>(
      `SELECT (SELECT count(*) FROM app.users WHERE zitadel_user_id = $2) AS users,
              (SELECT count(*) FROM app.api_clients WHERE tenant_id = $1) AS clients`,
      [w.scope.tenantId, w.machineId],
    );
    expect(rows[0]).toEqual({ users: '0', clients: '0' });
  });
});

describe('revoke', () => {
  it('S4 revoke closes the client, bumps access and deactivates the machine', async () => {
    const w = await world();
    const created = await w.service.create(w.scope, w.actor, randomUUID(), body());
    const before = await authzVersion(w.scope.tenantId);

    const revoked = await w.service.revokeCommand(
      w.scope,
      w.actor,
      randomUUID(),
      created.client.id,
    );

    expect(revoked.status).toBe('revoked');
    expect(revoked.revokedAt).not.toBeNull();
    const { rows } = await owner.query<{ status: string; revoked_by: string }>(
      'SELECT status, revoked_by FROM app.api_clients WHERE id = $1',
      [created.client.id],
    );
    expect(rows).toEqual([{ status: 'revoked', revoked_by: w.founderId }]);
    expect(await authzVersion(w.scope.tenantId)).toBeGreaterThan(before);
    expect(w.zitadel.deactivateUser).toHaveBeenCalledWith(w.machineId);
    const { rows: audit } = await owner.query<{ n: string }>(
      `SELECT count(*) AS n FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'api_clients.revoke' AND entity_id = $2`,
      [w.scope.tenantId, created.client.id],
    );
    expect(Number(audit[0]?.n)).toBe(1);
  });

  it("S5 revoking twice is 409; another company's client is 404", async () => {
    const w = await world();
    const created = await w.service.create(w.scope, w.actor, randomUUID(), body());
    await w.service.revokeCommand(w.scope, w.actor, randomUUID(), created.client.id);

    const twice = await rejection(
      w.service.revokeCommand(w.scope, w.actor, randomUUID(), created.client.id),
    );
    expect(twice).toBeInstanceOf(ConflictException);
    expect((twice as ConflictException).getResponse()).toMatchObject({
      message: 'This API client is not active.',
    });

    const second = randomUUID();
    await withTx(db, w.scope, w.actor, (tx) =>
      tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
            VALUES (${second}, ${w.scope.tenantId}, ${second}, ${`E-${second}`}, ${`E-${second}`}, ${`E-${second}`}, false)`,
      ),
    );
    const foreign = await rejection(
      w.service.revokeCommand(
        { tenantId: w.scope.tenantId, organizationId: second },
        w.actor,
        randomUUID(),
        created.client.id,
      ),
    );
    expect(foreign).toBeInstanceOf(NotFoundException);
  });
});

describe('lookup', () => {
  it('S7 findByZitadelUserId finds the client of the tenant only', async () => {
    const a = await world();
    const created = await a.service.create(a.scope, a.actor, randomUUID(), body());
    const b = await world();

    const found = await a.service.findByZitadelUserId(a.scope, a.machineId);
    expect(found).toMatchObject({
      id: created.client.id,
      organizationId: a.scope.organizationId,
      status: 'active',
      permissionKeys: ['crm.lead.write'],
      requestsPerMinute: 60,
      requestsPerDay: 10000,
      expiresAt: null,
    });
    expect(await a.service.findByZitadelUserId(b.scope, a.machineId)).toBeNull();
    expect(await a.service.findByZitadelUserId(a.scope, `unknown-${randomUUID()}`)).toBeNull();
  });
});
