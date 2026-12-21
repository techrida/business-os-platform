import { rm } from 'node:fs/promises';

import pg from 'pg';

import { setSeedActor } from '../db-seed.js';
import { requiredEnv } from '../index.js';
import { personaUsername } from '../personas.js';
import {
  PgProvisionStore,
  defaultStatePath,
  fileStateStore,
  provisionTenant,
  type ProvisionApi,
  type ProvisionResult,
} from '../provision-tenant.js';

export const SECOND_TENANT = {
  name: 'Sideline Ventures',
  founderKey: 'founder2',
  adminEmail: 'founder2@dev.bos.test',
  adminGivenName: 'Max',
  adminFamilyName: 'Profit',
  customer: {
    code: 'CUST-SIDE',
    legalName: 'Dev Customers Co',
    panVatNo: '765432109',
    addressLine: 'Lakeside Road',
    addressCity: 'Pokhara',
  },
} as const;

export interface ProvisionSecondTenantInput {
  api: ProvisionApi;
  projectId: string;
  /** The seed's .dev folder (dirname of BOS_DEV_PERSONAS_FILE). */
  devDir: string;
  /** The persona's password: the one in personas.json, or a new one the persona loop then keeps. */
  founderPassword: string;
  correlationId: string;
}

/** X-T10's provisionTenant for "Sideline Ventures" with founder2 as its dev administrator. Finished steps are skipped. */
export async function provisionSecondTenant(
  input: ProvisionSecondTenantInput,
): Promise<ProvisionResult> {
  const statePath = defaultStatePath(input.devDir, SECOND_TENANT.name);
  const state = fileStateStore(statePath);
  const saved = await state.read();
  if (saved?.tenantId) {
    const client = new pg.Client({ connectionString: requiredEnv('DATABASE_MIGRATE_URL') });
    await client.connect();
    try {
      const existing = await client.query('SELECT 1 FROM app.tenants WHERE id = $1', [
        saved.tenantId,
      ]);
      if ((existing.rowCount ?? 0) === 0) {
        await rm(statePath);
        console.log('demo seed: removed a provisioning state file of a wiped database');
      }
    } finally {
      await client.end();
    }
  }
  return provisionTenant(
    {
      api: input.api,
      store: PgProvisionStore.fromUrls(
        requiredEnv('DATABASE_MIGRATE_URL'),
        requiredEnv('DATABASE_URL'),
      ),
      state,
      projectId: input.projectId,
      loginOrigin: '',
      correlationId: input.correlationId,
      log: (line) => console.log('  provision: ' + line),
    },
    {
      name: SECOND_TENANT.name,
      adminEmail: SECOND_TENANT.adminEmail,
      adminGivenName: SECOND_TENANT.adminGivenName,
      adminFamilyName: SECOND_TENANT.adminFamilyName,
      devAdmin: {
        username: personaUsername(SECOND_TENANT.founderKey),
        password: input.founderPassword,
      },
    },
  );
}

export interface TenantFounder {
  zitadelOrgId: string;
  zitadelUserId: string;
  email: string;
  displayName: string;
  role: string;
}

/** The founder's membership and the near-match customer in the tenant of founder.zitadelOrgId. Returns rows written. */
export async function seedSecondTenantRows(
  pool: pg.Pool,
  correlationId: string,
  founder: TenantFounder,
): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const org = await client.query<{ id: string; tenant_id: string }>(
      `SELECT o.id, o.tenant_id FROM app.idp_orgs i
       JOIN app.organizations o ON o.tenant_id = i.tenant_id AND o.is_default
       WHERE i.zitadel_org_id = $1`,
      [founder.zitadelOrgId],
    );
    const entity = org.rows[0];
    if (!entity) throw new Error('demo seed: no tenant for the org of ' + founder.email);
    const tenantId = entity.tenant_id;
    const organizationId = entity.id;
    await setSeedActor(client, { tenantId, organizationId, correlationId });
    let written = 0;

    const staff = await client.query<{ id: string }>(
      `SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND zitadel_org_id = $2`,
      [tenantId, founder.zitadelOrgId],
    );
    const idpOrgId = staff.rows[0]?.id;
    if (!idpOrgId) throw new Error('demo seed: no staff app.idp_orgs row for ' + founder.email);

    const userInsert = await client.query(
      `INSERT INTO app.users (tenant_id, idp_org_id, zitadel_user_id, email, display_name, status, last_synced_at)
       VALUES ($1, $2, $3, $4, $5, 'active', now())
       ON CONFLICT (zitadel_user_id) DO NOTHING`,
      [tenantId, idpOrgId, founder.zitadelUserId, founder.email, founder.displayName],
    );
    written += userInsert.rowCount ?? 0;
    const user = await client.query<{ id: string }>(
      'SELECT id FROM app.users WHERE tenant_id = $1 AND zitadel_user_id = $2',
      [tenantId, founder.zitadelUserId],
    );
    const userId = user.rows[0]?.id;
    if (!userId) throw new Error('demo seed: no app.users row for ' + founder.email);
    const membership = await client.query(
      `INSERT INTO app.user_entities (tenant_id, organization_id, user_id, is_default, role_keys)
       SELECT $1::uuid, $2::uuid, $3::uuid, true, $4::text[]
       WHERE NOT EXISTS (
         SELECT 1 FROM app.user_entities WHERE tenant_id = $1::uuid AND user_id = $3::uuid
       )
       ON CONFLICT (tenant_id, organization_id, user_id) DO NOTHING`,
      [tenantId, organizationId, userId, [founder.role]],
    );
    written += membership.rowCount ?? 0;

    const partyInsert = await client.query(
      `INSERT INTO app.parties
         (tenant_id, code, legal_name, pan_vat_no, country, address_line, address_city, default_currency)
       SELECT $1::uuid, $2, $3, $4, 'NP', $5, $6, 'NPR'
       WHERE NOT EXISTS (
         SELECT 1 FROM app.parties WHERE tenant_id = $1::uuid AND code = $2
       )`,
      [
        tenantId,
        SECOND_TENANT.customer.code,
        SECOND_TENANT.customer.legalName,
        SECOND_TENANT.customer.panVatNo,
        SECOND_TENANT.customer.addressLine,
        SECOND_TENANT.customer.addressCity,
      ],
    );
    written += partyInsert.rowCount ?? 0;
    const party = await client.query<{ id: string }>(
      'SELECT id FROM app.parties WHERE tenant_id = $1 AND code = $2',
      [tenantId, SECOND_TENANT.customer.code],
    );
    const partyId = party.rows[0]?.id;
    if (!partyId) throw new Error('demo seed: no party ' + SECOND_TENANT.customer.code);
    const roleInsert = await client.query(
      `INSERT INTO app.party_roles (tenant_id, party_id, role) VALUES ($1, $2, 'customer')
       ON CONFLICT DO NOTHING`,
      [tenantId, partyId],
    );
    written += roleInsert.rowCount ?? 0;
    const customerInsert = await client.query(
      `INSERT INTO app.customers (id, tenant_id, relationship, owner_user_id)
       VALUES ($1, $2, 'active', $3::uuid)
       ON CONFLICT (id) DO NOTHING`,
      [partyId, tenantId, userId],
    );
    written += customerInsert.rowCount ?? 0;
    const account = await client.query(
      `INSERT INTO app.party_accounts (tenant_id, organization_id, party_id, owner_user_id, default_currency)
       VALUES ($1, $2, $3, $4, 'NPR') ON CONFLICT DO NOTHING`,
      [tenantId, organizationId, partyId, userId],
    );
    written += account.rowCount ?? 0;

    await client.query('COMMIT');
    return written;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
