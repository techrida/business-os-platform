// End to end: API-client leads use the real AppModule, machine authentication, tenant DB and limiter.
import 'reflect-metadata';

import { ErrorBodySchema, PublicLeadCreatedDtoSchema, type LeadIngestBody } from '@bos/contracts';
import { apiClients, createStaffUser, users } from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { systemActor, type TxScope, withTx } from '../../src/platform/db/tx';
import { startApp, type TestApp } from './support/app';
import { createIsolatedStaffOrg, ownerUrlOf } from './support/fixtures';

const e2e = inject('e2e');

let t: TestApp;
let pool: Pool;
let ownerPool: Pool;
let staff: Awaited<ReturnType<typeof createIsolatedStaffOrg>>['staff'];
let scope: TxScope;
let machineUserIds: Record<'allowed' | 'denied' | 'limited', string>;
let founderSub: string;

async function insertClient(
  zitadelUserId: string,
  permissionKeys: readonly string[],
  requestsPerMinute?: number,
): Promise<{ clientId: string; machineUserId: string }> {
  return withTx(drizzle({ client: pool }), scope, systemActor('e2e-public-leads'), async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        tenantId: scope.tenantId,
        idpOrgId: staff.idpOrgId,
        zitadelUserId,
        displayName: 'Website',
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
        name: 'Website',
        permissionKeys: [...permissionKeys],
        createdBy: user.id,
        ...(requestsPerMinute === undefined ? {} : { requestsPerMinute }),
      })
      .returning({ id: apiClients.id });
    if (client === undefined) throw new Error('no API client');
    return { clientId: client.id, machineUserId: user.id };
  });
}

const tokenFor = (userId: string) => t.token(staff, { userId, roles: [] });
const post = (token: string, key: string, body: LeadIngestBody) =>
  t
    .http()
    .post('/v1/public/leads')
    .set('authorization', `Bearer ${token}`)
    .set('idempotency-key', key)
    .send(body);

beforeAll(async () => {
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  scope = { tenantId: isolated.tenantId, organizationId: staff.organizationId };
  pool = new Pool({ connectionString: e2e.databaseUrl, max: 2 });
  ownerPool = new Pool({ connectionString: ownerUrlOf(e2e.databaseUrl), max: 1 });

  const allowed = await insertClient('machine-leads-1', ['crm.lead.write']);
  const denied = await insertClient('machine-leads-2', []);
  const limited = await insertClient('machine-leads-3', ['crm.lead.write'], 3);
  machineUserIds = {
    allowed: allowed.machineUserId,
    denied: denied.machineUserId,
    limited: limited.machineUserId,
  };

  // Give the person-token case a real active user in this isolated tenant.
  const founder = await createStaffUser(pool, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    idpOrgId: staff.idpOrgId,
    roleKeys: ['founder'],
  });
  const founderRow = await ownerPool.query<{ zitadel_user_id: string }>(
    'SELECT zitadel_user_id FROM app.users WHERE id = $1',
    [founder.userId],
  );
  const sub = founderRow.rows[0]?.zitadel_user_id;
  if (sub === undefined) throw new Error('no founder identity');
  founderSub = sub;

  t = await startApp();
});

afterAll(async () => {
  await t?.close();
  await pool?.end();
  await ownerPool?.end();
});

describe('public website leads (X-S11)', () => {
  it('P1 an API client posts a lead: 201, source website, audited as machine', async () => {
    const token = await tokenFor('machine-leads-1');
    const body = {
      companyName: 'E2E Traders',
      contactName: 'Sita',
      phone: '+9779812345678',
    };
    const res = await post(token, 'p1', body);
    expect(res.status).toBe(201);
    const created = PublicLeadCreatedDtoSchema.parse(res.body);
    expect(created.created).toBe(true);

    const lead = await ownerPool.query<{ source: string }>(
      'SELECT source FROM app.leads WHERE id = $1',
      [created.id],
    );
    expect(lead.rows).toEqual([{ source: 'website' }]);
    const audit = await ownerPool.query<{ actor_kind: string; actor_id: string }>(
      "SELECT actor_kind, actor_id FROM audit.audit_events WHERE entity_id = $1 AND action = 'lead.intake'",
      [created.id],
    );
    expect(audit.rows).toEqual([{ actor_kind: 'machine', actor_id: machineUserIds.allowed }]);
  });

  it('P2 the same key and body answer the first answer again', async () => {
    const token = await tokenFor('machine-leads-1');
    const body = {
      companyName: 'E2E Traders',
      contactName: 'Sita',
      phone: '+9779812345678',
    };
    const first = await post(token, 'p1', body);
    const replay = await post(token, 'p1', body);
    expect(replay.status).toBe(201);
    expect(replay.text).toBe(first.text);
    const rows = await ownerPool.query<{ n: string }>(
      "SELECT count(*) AS n FROM app.leads WHERE company_name = 'E2E Traders'",
    );
    expect(Number(rows.rows[0]?.n ?? 0)).toBe(1);
  });

  it('P3 the same key with another body is 422', async () => {
    const token = await tokenFor('machine-leads-1');
    const firstBody = {
      companyName: 'P3 Traders',
      contactName: 'Sita',
      email: 'sita-p3@example.test',
    };
    const first = await post(token, 'p3', firstBody);
    expect(first.status).toBe(201);
    const changed = await post(token, 'p3', { ...firstBody, contactName: 'Gita' });
    expect(changed.status).toBe(422);
  });

  it('P4 no Idempotency-Key is 400', async () => {
    const res = await t
      .http()
      .post('/v1/public/leads')
      .set('authorization', `Bearer ${await tokenFor('machine-leads-1')}`)
      .send({ companyName: 'P4 Traders', contactName: 'Sita', email: 'sita-p4@example.test' });
    expect(res.status).toBe(400);
  });

  it('P5 no token is 401', async () => {
    const res = await t.http().post('/v1/public/leads').send({
      companyName: 'P5 Traders',
      contactName: 'Sita',
      email: 'sita-p5@example.test',
    });
    expect(res.status).toBe(401);
  });

  it('P6 a client without Create leads is refused', async () => {
    const res = await post(await tokenFor('machine-leads-2'), 'p6', {
      companyName: 'P6 Traders',
      contactName: 'Sita',
      email: 'sita-p6@example.test',
    });
    expect(res.status).toBe(403);
  });

  it('P7 the fourth request in a minute is 429 with Retry-After', async () => {
    const token = await tokenFor('machine-leads-3');
    for (let i = 1; i <= 3; i += 1) {
      const res = await post(token, `p7-${i}`, {
        companyName: `P7 company ${i}`,
        contactName: 'Sita',
        email: `sita-p7-${i}@example.test`,
      });
      expect(res.status).toBe(201);
    }
    const fourth = await post(token, 'p7-4', {
      companyName: 'P7 company 4',
      contactName: 'Sita',
      email: 'sita-p7-4@example.test',
    });
    expect(fourth.status).toBe(429);
    const retryAfter = Number(fourth.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  it('P8 a body without email and phone is 400', async () => {
    const res = await post(await tokenFor('machine-leads-1'), 'p8', {
      companyName: 'X',
      contactName: 'Y',
    });
    expect(res.status).toBe(400);
    const error = ErrorBodySchema.parse(res.body);
    expect(error.error.message).toContain('an email or a phone number is required');
  });

  it("P9 a person's token is refused even with crm.lead.write", async () => {
    const token = await t.token(staff, { userId: founderSub, roles: ['founder'] });
    const res = await post(token, 'p9', {
      companyName: 'P9 Traders',
      contactName: 'Sita',
      email: 'sita-p9@example.test',
    });
    expect(res.status).toBe(403);
    const error = ErrorBodySchema.parse(res.body);
    expect(error.error).toMatchObject({ code: 'forbidden', reason: 'no_permission' });
  });
});
