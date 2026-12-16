// The demo seed's entry (P7, X-U08). `main` in ../index.ts loads this file with a dynamic import only when
// BOS_DEMO_SEED=1, so the production bootstrap never loads it.
import { dirname } from 'node:path';

import pg from 'pg';

import { setSeedActor, type DevPersona } from '../db-seed.js';
import type { DemoSeedHook } from '../index.js';
import { generatePassword } from '../personas.js';
import { seedDemoCommercial } from './commercial.js';
import type { DemoSeedContext } from './context.js';
import { seedDemoFinance } from './finance.js';
import { seedDemoPeople } from './people.js';
import { DEMO_API_CLIENT, DEMO_ORGS, DEMO_PERSONAS, DEMO_TENANT_ORGS } from './personas.js';
import { seedDemoApiClient, seedDemoPlatform } from './platform.js';
import { provisionSecondTenant, seedSecondTenantRows } from './second-tenant.js';
import { seedDemoSupply } from './supply.js';

export interface DemoStaffPerson extends DevPersona {
  role: string;
}

/** Throws unless env BOS_DEMO_SEED is exactly '1'. */
export function assertDemoSeedAllowed(env: NodeJS.ProcessEnv): void {
  if (env['BOS_DEMO_SEED'] !== '1') {
    throw new Error(
      'The demo seed runs only with BOS_DEMO_SEED=1. It is for dev and test stacks, never production.',
    );
  }
}

/** Calls the five lane functions in the order platform, people, finance, supply, commercial. */
export async function runDemoSeed(ctx: DemoSeedContext): Promise<void> {
  assertDemoSeedAllowed(process.env);
  await seedDemoPlatform(ctx);
  await seedDemoPeople(ctx);
  await seedDemoFinance(ctx);
  await seedDemoSupply(ctx);
  await seedDemoCommercial(ctx);
}

/** Inserts the demo staff people's users and memberships, then reads every dev persona's user id. */
export async function demoSeedContext(
  pool: pg.Pool,
  staffZitadelOrgId: string,
  correlationId: string,
  people: readonly DemoStaffPerson[],
): Promise<DemoSeedContext> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // The staff IdP org names the tenant; the demo rows go to that tenant's default entity (as seedKernel).
    const org = await client.query<{ id: string; tenant_id: string }>(
      `SELECT o.id, o.tenant_id FROM app.idp_orgs i
       JOIN app.organizations o ON o.tenant_id = i.tenant_id AND o.is_default
       WHERE i.zitadel_org_id = $1`,
      [staffZitadelOrgId],
    );
    const staff = org.rows[0];
    if (!staff) {
      throw new Error(
        `no default entity for staff IdP org ${staffZitadelOrgId}: app.idp_orgs or app.organizations has no row`,
      );
    }
    const tenantId = staff.tenant_id;
    const organizationId = staff.id;
    await setSeedActor(client, { tenantId, organizationId, correlationId });

    const staffOrg = await client.query<{ id: string }>(
      `SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND kind = 'staff'`,
      [tenantId],
    );
    const idpOrgId = staffOrg.rows[0]?.id;
    if (!idpOrgId) throw new Error('demo seed: the tenant has no staff app.idp_orgs row');

    // Same rules as the dev people step: a user is inserted when absent, a membership only when the user has none.
    for (const person of people) {
      await client.query(
        `INSERT INTO app.users (tenant_id, idp_org_id, zitadel_user_id, email, display_name, status, last_synced_at)
         VALUES ($1, $2, $3, $4, $5, 'active', now())
         ON CONFLICT (zitadel_user_id) DO NOTHING`,
        [tenantId, idpOrgId, person.zitadelUserId, person.email, person.displayName],
      );
      const user = await client.query<{ id: string }>(
        'SELECT id FROM app.users WHERE tenant_id = $1 AND zitadel_user_id = $2',
        [tenantId, person.zitadelUserId],
      );
      const userId = user.rows[0]?.id;
      if (!userId) {
        throw new Error(
          `demo seed: no app.users row for persona "${person.personaKey}" after the insert`,
        );
      }
      await client.query(
        `INSERT INTO app.user_entities (tenant_id, organization_id, user_id, is_default, role_keys)
         SELECT $1::uuid, $2::uuid, $3::uuid, true, $4::text[]
         WHERE NOT EXISTS (
           SELECT 1 FROM app.user_entities WHERE tenant_id = $1::uuid AND user_id = $3::uuid
         )
         ON CONFLICT (tenant_id, organization_id, user_id) DO NOTHING`,
        [tenantId, organizationId, userId, [person.role]],
      );
    }

    // The persona key is the local part of the login (personaUsername).
    const devUsers = await client.query<{ id: string; email: string }>(
      `SELECT id, email FROM app.users WHERE tenant_id = $1 AND email LIKE '%@dev.bos.test'`,
      [tenantId],
    );
    const users = new Map(devUsers.rows.map((row) => [row.email.split('@')[0] ?? '', row.id]));
    await client.query('COMMIT');
    return { pool, tenantId, organizationId, users, correlationId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** What `main` hands to runSeed when BOS_DEMO_SEED=1. */
export function demoSeedHook(connectionString: string): Promise<DemoSeedHook> {
  assertDemoSeedAllowed(process.env);
  const pool = new pg.Pool({ connectionString, max: 2 });
  let deferred = false;
  return Promise.resolve({
    orgs: DEMO_ORGS,
    personas: DEMO_PERSONAS,
    tenantOrgs: DEMO_TENANT_ORGS,
    provisionTenants: async (input) => {
      const staff = await pool.query(
        "SELECT 1 FROM app.idp_orgs WHERE zitadel_org_id = $1 AND kind = 'staff'",
        [input.staffZitadelOrgId],
      );
      if ((staff.rowCount ?? 0) === 0) {
        deferred = true;
        return false;
      }
      deferred = false;
      let password = input.passwords.get('founder2');
      if (!password) {
        password = generatePassword();
        input.passwords.set('founder2', password);
      }
      await provisionSecondTenant({
        api: input.api,
        projectId: input.projectId,
        devDir: dirname(process.env['BOS_DEV_PERSONAS_FILE'] ?? '.dev/personas.json'),
        founderPassword: password,
        correlationId: input.correlationId,
      });
      return true;
    },
    tenantsDeferred: () => deferred,
    apiClient: {
      username: DEMO_API_CLIENT.username,
      name: DEMO_API_CLIENT.name,
      description: DEMO_API_CLIENT.description,
    },
    seed: async (staffOrg, correlationId, people, apiClientZitadelUserId) => {
      const ctx = await demoSeedContext(pool, staffOrg, correlationId, people);
      await runDemoSeed(ctx);
      await seedDemoApiClient(ctx, apiClientZitadelUserId);
    },
    seedTenants: async (correlationId, founders) => {
      for (const f of founders) await seedSecondTenantRows(pool, correlationId, f);
    },
    close: () => pool.end(),
  });
}
