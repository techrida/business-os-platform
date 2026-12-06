// A machine (an API client's ZITADEL service account) through the whole API (X-S08): it reaches only @PublicApi routes
// whose key is on its row, a revoke stops it on its next request, and over its per-minute count it gets 429.
// ApiClientsModule is imported here: the lead's wire PR adds it to AppModule.
import 'reflect-metadata';

import { apiClients, users } from '@bos/db';
import { Controller, Get, Module, Post } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { ApiClientsModule } from '../../src/platform/api-clients/api-clients.module';
import { Can, PublicApi } from '../../src/platform/authz/decorators';
import { systemActor, type TxScope, withTx } from '../../src/platform/db/tx';
import { startApp, type TestApp } from './support/app';
import { createIsolatedStaffOrg } from './support/fixtures';

const e2e = inject('e2e');

@Controller('v1/machine-probe')
class MachineProbeController {
  @PublicApi()
  @Can('crm.lead.write')
  @Post('write')
  write(): { ok: true } {
    return { ok: true };
  }

  @PublicApi()
  @Can('crm.lead.read')
  @Get('read')
  read(): { ok: true } {
    return { ok: true };
  }

  @Can('crm.lead.write')
  @Post('private')
  private(): { ok: true } {
    return { ok: true };
  }
}

let t: TestApp;
let pool: Pool;
let staff: Awaited<ReturnType<typeof createIsolatedStaffOrg>>['staff'];
let scope: TxScope;
let clientId: string;

/** A hidden machine user and its API client in the isolated tenant; returns the client id. */
async function insertClient(zitadelUserId: string, requestsPerMinute?: number): Promise<string> {
  return withTx(drizzle({ client: pool }), scope, systemActor('e2e'), async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        tenantId: scope.tenantId,
        idpOrgId: staff.idpOrgId,
        zitadelUserId,
        displayName: 'Probe client',
        status: 'active',
        hiddenReason: 'service_account',
      })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('no machine user');
    const [client] = await tx
      .insert(apiClients)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        userId: user.id,
        name: 'Probe client',
        permissionKeys: ['crm.lead.write'],
        createdBy: user.id,
        ...(requestsPerMinute === undefined ? {} : { requestsPerMinute }),
      })
      .returning({ id: apiClients.id });
    if (client === undefined) throw new Error('no client');
    return client.id;
  });
}

const tokenFor = (userId: string) => t.token(staff, { userId, roles: [] });

beforeAll(async () => {
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  scope = { tenantId: isolated.tenantId, organizationId: staff.organizationId };
  pool = new Pool({ connectionString: e2e.databaseUrl, max: 2 });
  clientId = await insertClient('machine-e2e-1');
  t = await startApp({
    wrapRoot: (appModule) => {
      class MachineRoot {}
      Module({ imports: [appModule, ApiClientsModule], controllers: [MachineProbeController] })(
        MachineRoot,
      );
      return MachineRoot;
    },
  });
});

afterAll(async () => {
  await t?.close();
  await pool?.end();
});

describe('machine identity (X-S08)', () => {
  it('E1 a machine calls a public route it holds the key for', async () => {
    const res = await t
      .http()
      .post('/v1/machine-probe/write')
      .set('Authorization', `Bearer ${await tokenFor('machine-e2e-1')}`);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ ok: true });
  });

  it('E2 a machine is refused on every other route', async () => {
    const token = await tokenFor('machine-e2e-1');
    const priv = await t
      .http()
      .post('/v1/machine-probe/private')
      .set('Authorization', `Bearer ${token}`);
    expect(priv.status).toBe(403);
    expect(priv.body).toMatchObject({ error: { code: 'forbidden', reason: 'no_permission' } });
    const me = await t.http().get('/v1/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(403);
  });

  it('E3 a machine is refused a public route whose key it lacks', async () => {
    const res = await t
      .http()
      .get('/v1/machine-probe/read')
      .set('Authorization', `Bearer ${await tokenFor('machine-e2e-1')}`);
    expect(res.status).toBe(403);
  });

  it('E4 a revoked client is refused on its next request', async () => {
    const token = await tokenFor('machine-e2e-1');
    const before = await t
      .http()
      .post('/v1/machine-probe/write')
      .set('Authorization', `Bearer ${token}`);
    expect(before.status).toBe(201);
    await withTx(drizzle({ client: pool }), scope, systemActor('e2e'), async (tx) => {
      await tx
        .update(apiClients)
        .set({ status: 'revoked', revokedAt: new Date() })
        .where(and(eq(apiClients.tenantId, scope.tenantId), eq(apiClients.id, clientId)));
      await tx.execute(
        sql`INSERT INTO app.authz_versions (tenant_id, version) VALUES (${scope.tenantId}, 1)
            ON CONFLICT (tenant_id) DO UPDATE SET version = app.authz_versions.version + 1`,
      );
    });
    const after = await t
      .http()
      .post('/v1/machine-probe/write')
      .set('Authorization', `Bearer ${token}`);
    expect(after.status).toBe(403);
    expect(after.body).toMatchObject({ error: { code: 'forbidden', reason: 'inactive_user' } });
  });

  it('E5 the fourth request in a minute is 429 with Retry-After', async () => {
    await insertClient('machine-e2e-2', 3);
    const token = await tokenFor('machine-e2e-2');
    for (let i = 0; i < 3; i += 1) {
      const ok = await t
        .http()
        .post('/v1/machine-probe/write')
        .set('Authorization', `Bearer ${token}`);
      expect(ok.status).toBe(201);
    }
    const fourth = await t
      .http()
      .post('/v1/machine-probe/write')
      .set('Authorization', `Bearer ${token}`);
    expect(fourth.status).toBe(429);
    const retryAfter = Number(fourth.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });
});
