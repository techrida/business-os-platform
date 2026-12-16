import { createHash } from 'node:crypto';

import type { DbHandle } from '@bos/db';

export class DemoDataError extends Error {}
export type Pool = DbHandle['pool'];
export type PoolClient = NonNullable<Parameters<Parameters<Pool['connect']>[0]>[1]>;

/** Persona keys the command acts as. */
export type DemoActor = 'founder' | 'sales' | 'accountant' | 'finance' | 'finance2';

export interface DemoUser {
  userId: string;
  zitadelUserId: string;
  idpOrgId: string;
  departmentId: string | null;
  roles: string[];
}

export interface DemoTarget {
  tenantId: string;
  organizationId: string;
  users: Record<DemoActor, DemoUser>;
  /** The dev customer (party code CUST-DEV, app.customers row of db-seed.ts:822-838). */
  customers: { dev: string };
  /** The VAT13 tax code in force. */
  vatTaxCodeId: string;
  /** organizations.created_at of the demo company: the fixed end of the history. */
  anchor: Date;
}

/** A stable uuid from the tenant and a key (copy of perfId, company.ts:12-15, prefix 'bos-demo-v1:' + tenantId + ':'). */
export function demoId(tenantId: string, key: string): string {
  const hex = createHash('sha256').update(`bos-demo-v1:${tenantId}:${key}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Throws DemoDataError unless BOS_DEMO_SEED is '1', NODE_ENV is development or test, and the host is local. */
export function assertDemoDatabase(url: string, env: NodeJS.ProcessEnv): void {
  let host: string | undefined;
  try {
    host = new URL(url).hostname;
  } catch {
    host = undefined;
  }
  const ok =
    env['BOS_DEMO_SEED'] === '1' &&
    ['development', 'test'].includes(env['NODE_ENV'] ?? '') &&
    host !== undefined &&
    ['localhost', '127.0.0.1', '[::1]'].includes(host);
  if (!ok) {
    throw new DemoDataError(
      'Demo data needs BOS_DEMO_SEED=1, NODE_ENV=development or test, and a database on localhost',
    );
  }
}

/** Finds the first demo tenant by the founder persona's email. */
export async function resolveDemoTarget(pool: Pool): Promise<DemoTarget> {
  const company = await pool.query<{
    tenant_id: string;
    organization_id: string;
    created_at: Date;
  }>(
    `SELECT u.tenant_id, o.id AS organization_id, o.created_at
     FROM app.users u
     JOIN app.organizations o ON o.tenant_id = u.tenant_id AND o.is_default
     WHERE u.email = 'founder@dev.bos.test'`,
  );
  if (company.rows.length !== 1) {
    throw new DemoDataError('No demo company: run pnpm seed with BOS_DEMO_SEED=1 first');
  }
  const {
    tenant_id: tenantId,
    organization_id: organizationId,
    created_at: anchor,
  } = company.rows[0]!;
  const actors: DemoActor[] = ['founder', 'sales', 'accountant', 'finance', 'finance2'];
  const users = {} as Record<DemoActor, DemoUser>;
  for (const key of actors) {
    const result = await pool.query<{
      id: string;
      zitadel_user_id: string;
      idp_org_id: string;
      department_id: string | null;
      role_keys: string[] | null;
    }>(
      `SELECT u.id, u.zitadel_user_id, u.idp_org_id, ue.department_id, ue.role_keys
       FROM app.users u
       JOIN app.user_entities ue ON ue.tenant_id = u.tenant_id AND ue.user_id = u.id AND ue.organization_id = $2
       WHERE u.tenant_id = $1 AND u.email = $3`,
      [tenantId, organizationId, `${key}@dev.bos.test`],
    );
    const row = result.rows[0];
    if (!row) throw new DemoDataError('No persona ' + key);
    let roles = row.role_keys;
    if (roles === null) {
      const roleRows = await pool.query<{ role_key: string }>(
        'SELECT role_key FROM app.user_roles WHERE tenant_id = $1 AND user_id = $2',
        [tenantId, row.id],
      );
      roles = roleRows.rows.map((r) => r.role_key);
    }
    users[key] = {
      userId: row.id,
      zitadelUserId: row.zitadel_user_id,
      idpOrgId: row.idp_org_id,
      departmentId: row.department_id,
      roles,
    };
  }
  const customer = await pool.query<{ id: string }>(
    `SELECT c.id
     FROM app.customers c
     JOIN app.parties p ON p.tenant_id = c.tenant_id AND p.id = c.id
     WHERE c.tenant_id = $1 AND p.code = 'CUST-DEV'`,
    [tenantId],
  );
  if ((customer.rowCount ?? 0) === 0) throw new DemoDataError('No customer CUST-DEV');
  const tax = await pool.query<{ id: string }>(
    `SELECT id FROM app.tax_codes WHERE tenant_id = $1 AND code = 'VAT13'
     ORDER BY effective_from DESC LIMIT 1`,
    [tenantId],
  );
  const vatTaxCodeId = tax.rows[0]?.id;
  if (!vatTaxCodeId) throw new DemoDataError('No tax code VAT13');
  return {
    tenantId,
    organizationId,
    users,
    customers: { dev: customer.rows[0]!.id },
    vatTaxCodeId,
    anchor,
  };
}

export async function demoTx<T>(
  pool: Pool,
  target: Pick<DemoTarget, 'tenantId' | 'organizationId'>,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
              set_config('bos.actor_kind', 'seed', true), set_config('bos.actor_id', 'demo-data', true),
              set_config('bos.correlation_id', 'demo-data', true), set_config('bos.ip', '', true),
              set_config('bos.user_agent', '', true)`,
      [target.tenantId, target.organizationId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
