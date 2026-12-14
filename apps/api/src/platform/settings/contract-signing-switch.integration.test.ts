import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createParty, createPortalUser, createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Principal } from '../authz/principal';
import type { RoleCache } from '../authz/role-cache';
import { bindIdentity, bindPrincipal, runWithRequestStore } from '../tenancy/request-context';
import { SettingsService } from './settings.service';
import { SettingsController } from './settings.controller';
import { systemActor, withTx } from '../db/tx';

let testDb: TestDatabase;
let pool: Pool;
let db: ConstructorParameters<typeof SettingsService>[0];
let controller: SettingsController;
let scope: { tenantId: string; organizationId: string };
let founder: Principal;
let managerId: string;
let salesId: string;
let foreignSignerId: string;

const grants = new Map([
  ['admin.settings.write', 'all'],
  ['contract.sign', 'all'],
]) as Principal['grants'];

function as<T>(fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore(`c16-signing-switch-${randomUUID()}`, () => {
    bindIdentity({
      tenantId: founder.tenantId,
      organizationId: founder.organizationId,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: founder.idpOrgId,
      userId: founder.zitadelUserId,
      roles: founder.roles,
      departmentId: null,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(founder);
    return fn();
  });
}

async function put(key: string, value: unknown): Promise<unknown> {
  return as(() => controller.putSetting(key, { value }));
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException)
      return { status: error.getStatus(), body: error.getResponse() };
    throw error;
  }
  throw new Error('Expected setting update to be refused');
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  pool.on('error', () => undefined);
  db = drizzle({ client: pool });
  const tenant = await createTenantWithEntity(pool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };

  const founderUser = await createStaffUser(pool, { ...tenant, roleKeys: ['founder'] });
  const manager = await createStaffUser(pool, { ...tenant, roleKeys: ['management'] });
  const sales = await createStaffUser(pool, { ...tenant, roleKeys: ['sales'] });
  managerId = manager.userId;
  salesId = sales.userId;
  const customer = await createParty(pool, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    kind: 'customer',
  });
  const portal = await createPortalUser(pool, {
    tenantId: scope.tenantId,
    idpOrgId: customer.idpOrgId,
  });
  foreignSignerId = portal.userId;
  founder = {
    userId: founderUser.userId,
    zitadelUserId: `c16-${founderUser.userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: tenant.idpOrgId,
    roles: ['founder'],
    departmentId: null,
    level: 'staff',
    status: 'active',
    grants,
  };

  const roleCache = {
    grantsFor: async (_tenantId: string, _organizationId: string, roleKeys: readonly string[]) =>
      roleKeys.some((role) => role === 'founder' || role === 'management')
        ? new Map([['contract.sign', 'all']])
        : new Map(),
  } as unknown as RoleCache;
  controller = new SettingsController(db, new SettingsService(db), {} as never, roleCache);
});

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

async function confirmTemplateWording(): Promise<void> {
  await withTx(db, scope, systemActor('c16-signing-switch-test'), (tx) =>
    tx.execute(sql`
      INSERT INTO app.document_templates
        (tenant_id, organization_id, document_type, contract_type, name, status, layout, blocks,
         signature_block, published_at, wording_confirmed_at, wording_confirmed_by)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'contract', 'nda',
        'C16 signing switch', 'published', 'banded', '[]'::jsonb,
        '{"companySignatoryLabel":"Company","customerAcceptanceLabel":"Customer","showDate":false,"showStamp":false}'::jsonb,
        now(), now(), ${managerId}::uuid)
    `),
  );
}

describe('contract signing switch readiness', () => {
  it('G1 refuses to turn on until signatories and confirmed wording are recorded', async () => {
    expect(await refusal(put('outbound.contract_signing', true))).toMatchObject({
      status: 409,
      body: { code: 'signing_not_ready', details: { missing: 'signatories,wording' } },
    });
    await put('contracts.signatories', [managerId]);
    expect(await refusal(put('outbound.contract_signing', true))).toMatchObject({
      status: 409,
      body: { code: 'signing_not_ready', details: { missing: 'wording' } },
    });
    await confirmTemplateWording();
    await put('contracts.signatories', []);
    expect(await refusal(put('outbound.contract_signing', true))).toMatchObject({
      status: 409,
      body: { code: 'signing_not_ready', details: { missing: 'signatories' } },
    });
  });

  it('G2 turns on with a named signatory and confirmed published contract wording', async () => {
    await put('contracts.signatories', [managerId]);
    await expect(put('outbound.contract_signing', true)).resolves.toMatchObject({ version: 1 });
  });

  it('G3 accepts only active staff who can sign contracts', async () => {
    for (const userId of [salesId, foreignSignerId, randomUUID()]) {
      expect(await refusal(put('contracts.signatories', [userId]))).toMatchObject({
        status: 400,
        body: { code: 'invalid_signatory' },
      });
    }
    await expect(put('contracts.signatories', [managerId])).resolves.toMatchObject({ version: 4 });
  });

  it('G4 always allows turning signing off', async () => {
    await put('contracts.signatories', []);
    await expect(put('outbound.contract_signing', false)).resolves.toMatchObject({ version: 2 });
  });
});
