// Integration tests of who a vendor email goes to, and of the "Emails to vendors" switch, on a real Postgres
// (Testcontainers, needs Docker). Real: migrations as bos_owner, queries as bos_app, SettingsService.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/vendor-recipients.integration.test.ts
import 'reflect-metadata';

import { createParty, createPortalUser, createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { resolveVendorRecipients, vendorEmailsEnabled } from './vendor-recipients';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let staffUserId = '';

const exec = (q: ReturnType<typeof sql>) =>
  withTx(db, scopeA, systemActor('test'), (tx) => tx.execute(q));
const recipientsOf = (vendorId: string) =>
  withTx(db, scopeA, systemActor('test'), (tx) => resolveVendorRecipients(tx, scopeA, vendorId));

/** A vendor party with its IdP org and its vendors row. */
async function vendor(): Promise<{ vendorId: string; idpOrgId: string }> {
  const { partyId, idpOrgId } = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'vendor',
    organizationId: scopeA.organizationId,
  });
  const name = `Vendor ${partyId.slice(0, 6)}`;
  await exec(
    sql`UPDATE app.parties SET legal_name = ${name}, kind = 'foreign', country = 'US'
        WHERE tenant_id = ${scopeA.tenantId} AND id = ${partyId}`,
  );
  await exec(
    sql`INSERT INTO app.vendors (id, tenant_id, created_by)
        VALUES (${partyId}, ${scopeA.tenantId}, ${staffUserId})`,
  );
  return { vendorId: partyId, idpOrgId };
}

/** A portal user of the vendor with `email` and `status`. */
async function portalUser(idpOrgId: string, email: string, status = 'active'): Promise<void> {
  const { userId } = await createPortalUser(appPool, { tenantId: scopeA.tenantId, idpOrgId });
  await exec(sql`UPDATE app.users SET email = ${email}, status = ${status} WHERE id = ${userId}`);
}

async function contact(vendorId: string, email: string | null, isPrimary: boolean): Promise<void> {
  await exec(
    sql`INSERT INTO app.party_contacts (tenant_id, party_id, full_name, email_norm, is_primary)
        VALUES (${scopeA.tenantId}, ${vendorId}, 'Contact', ${email}, ${isPrimary})`,
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  staffUserId = (await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId })).userId;
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('vendor email recipients', () => {
  it('lists the active portal users of the vendor, lower-cased and sorted', async () => {
    const v = await vendor();
    await portalUser(v.idpOrgId, 'Zed@Vendor.test');
    await portalUser(v.idpOrgId, 'amy@vendor.test');
    await portalUser(v.idpOrgId, 'gone@vendor.test', 'inactive');
    await contact(v.vendorId, 'primary@vendor.test', true);

    expect(await recipientsOf(v.vendorId)).toEqual({
      emails: ['amy@vendor.test', 'zed@vendor.test'],
      usedPrimaryContact: false,
    });
  });

  it('falls back to the primary contact when there is no active portal user', async () => {
    const v = await vendor();
    await contact(v.vendorId, 'other@vendor.test', false);
    await contact(v.vendorId, 'primary@vendor.test', true);

    expect(await recipientsOf(v.vendorId)).toEqual({
      emails: ['primary@vendor.test'],
      usedPrimaryContact: true,
    });
  });

  it('has nobody to email when the primary contact has no email', async () => {
    const v = await vendor();
    await contact(v.vendorId, null, true);
    await contact(v.vendorId, 'other@vendor.test', false);

    expect(await recipientsOf(v.vendorId)).toEqual({ emails: [], usedPrimaryContact: false });
  });

  it('reads the switch, off by default', async () => {
    expect(await vendorEmailsEnabled(db, scopeA)).toBe(false);
    await exec(
      sql`INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'outbound.vendor_emails', 1, 'true'::jsonb)`,
    );
    expect(await vendorEmailsEnabled(db, scopeA)).toBe(true);
    // Inside a transaction too: callers read the switch through the transaction they already hold.
    expect(
      await withTx(db, scopeA, systemActor('test'), (tx) => vendorEmailsEnabled(tx, scopeA)),
    ).toBe(true);
  });
});
