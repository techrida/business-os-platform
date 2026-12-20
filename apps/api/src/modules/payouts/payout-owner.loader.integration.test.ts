// The payout proof owner loader under the tenant rule (P7 unit F11, R-55): documents calls `resource(scope, id)`
// with no transaction, also from the worker where no request sets the tenant, so the loader must open its own
// read-only scope instead of reading on bare `db`.
// Runs against a real postgres:16-alpine container started by Testcontainers.
import { randomUUID } from 'node:crypto';

import {
  createCompanyBankAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { drizzlePayoutHeadLoader } from './payout-owner.policy';

let testDb: TestDatabase;
let owner: Pool;
let appPool: Pool;
let appDb: Db;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.adminUrl, max: 2 });
  const { rows } = await owner.query(
    `SELECT 1 FROM pg_policies
      WHERE schemaname = 'app' AND tablename = 'payment_requests' AND policyname = 'tenant_isolation'`,
  );
  if (rows.length === 0) await owner.query(`SELECT app.enable_tenant_rls('app.payment_requests')`);
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  appDb = drizzle({ client: appPool });
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await owner?.end();
  await testDb?.drop();
});

async function asOwner<T>(scope: TxScope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await owner.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('bos.tenant_id', $1, true)`, [scope.tenantId]);
    await c.query(`SELECT set_config('bos.organization_id', $1, true)`, [scope.organizationId]);
    await c.query(
      `SELECT set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:payout-test', true),
              set_config('bos.correlation_id', $1, true)`,
      [`sys-${randomUUID()}`],
    );
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

/** An approved payment request of a fresh tenant, inserted on the owner connection. */
async function approvedRequest(): Promise<{ scope: TxScope; id: string }> {
  const tenant = await createTenantWithEntity(owner);
  const scope: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const requester = await createStaffUser(owner, { ...tenant });
  const verifier = await createStaffUser(owner, { ...tenant });
  const { partyId: vendorId } = await createParty(owner, {
    tenantId: scope.tenantId,
    kind: 'vendor',
  });
  const { id: payingAccountId } = await createCompanyBankAccount(owner, scope);
  const id = randomUUID();
  await asOwner(scope, async (c) => {
    await c.query(
      `UPDATE app.parties SET legal_name = 'Himal Supplies Pvt. Ltd.', pan_vat_no = $3, country = 'NP'
       WHERE tenant_id = $2 AND id = $1`,
      [vendorId, scope.tenantId, randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9)],
    );
    await c.query(
      `INSERT INTO app.vendors (id, tenant_id, created_by)
       VALUES ($1, $2, $3)`,
      [vendorId, scope.tenantId, requester.userId],
    );
    await c.query(
      `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
       VALUES ($1, $2, $3, 'NPR')`,
      [scope.tenantId, scope.organizationId, vendorId],
    );
    const { rows: docs } = await c.query<{ id: string }>(
      `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
       VALUES ($1, $2, 'test_memo', $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, randomUUID()],
    );
    const { rows: banks } = await c.query<{ id: string }>(
      `INSERT INTO app.vendor_bank_accounts
         (tenant_id, vendor_id, bank_name, account_name, account_number_enc, account_fingerprint, last4, status,
          proposed_by, proposed_via, verified_by, callback_evidence_document_id)
       VALUES ($1, $2, 'Nabil Bank', 'Himal Supplies', '\\x00', 'fp', '4321', 'active', $3, 'staff', $4, $5)
       RETURNING id`,
      [scope.tenantId, vendorId, requester.userId, verifier.userId, docs[0]?.id],
    );
    await c.query(
      `INSERT INTO app.payment_requests
         (id, tenant_id, organization_id, number, number_seq, fiscal_year, vendor_id, payment_type, currency,
          total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by)
       VALUES ($1, $2, $3, 'PAY-1', 1, '2083/84', $4, 'settlement', 'NPR', 565.00, $5, $6, '4321', 'approved', $7)`,
      [
        id,
        scope.tenantId,
        scope.organizationId,
        vendorId,
        payingAccountId,
        banks[0]?.id,
        requester.userId,
      ],
    );
  });
  return { scope, id };
}

describe('drizzlePayoutHeadLoader', () => {
  it('O4 the loader reads the request under the tenant rule with and without a transaction', async () => {
    const { scope: scopeA, id } = await approvedRequest();
    const { scope: scopeB } = await approvedRequest();
    const load = drizzlePayoutHeadLoader(appDb);
    const head = {
      status: 'approved',
      tenantId: scopeA.tenantId,
      organizationId: scopeA.organizationId,
    };

    expect(await load(scopeA, id)).toEqual(head);
    expect(await load(scopeB, id)).toBeUndefined();
    expect(
      await withTx(appDb, scopeA, systemActor('test'), async (tx) => await load(scopeA, id, tx)),
    ).toEqual(head);
  });
});
