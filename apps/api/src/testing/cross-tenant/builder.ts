import { randomUUID } from 'node:crypto';

import type { TenantWithEntity } from '@bos/db';

export interface CrossTenantContext {
  /** Owner-role pool, for building records only. */
  ownerPool: import('pg').Pool;
  tenantA: TenantWithEntity;
  tenantB: TenantWithEntity;
  /** `app.users.id` of a staff user of tenant A who holds the founder role. */
  userA: string;
  /** Customer portal user for records built under tenant A. */
  portalA: { userId: string; partyId: string; idpOrgId: string };
  /** Customer portal user used to probe tenant A records from tenant B. */
  portalB: { userId: string; partyId: string; idpOrgId: string };
  /** `app.users.id` of a staff user of tenant B who holds the founder role. */
  userB?: string;
  /** Temporary FILES_ROOT of this e2e run (set before startApp), for a builder that seeds a clean file. */
  filesRoot?: string;
}

export interface CrossTenantBuilder {
  /** Route families this builder covers, for example ['/v1/admin/departments']. A family is `familyOf(template)` (match.ts). */
  families: readonly string[];
  /** Creates one record in tenant A and returns the path parameters that address it, for example { id: '...' }. */
  build(ctx: CrossTenantContext): Promise<Readonly<Record<string, string>>>;
  /** Request bodies for write routes, keyed by `METHOD /path` with the path as a template. A route with no entry is sent `{}`. */
  bodies?: Readonly<Record<string, unknown>>;
  /** Builds a body from the returned record parameters when a write route needs another fixture's id. */
  body?: (key: string, params: Readonly<Record<string, string>>) => unknown;
  /** Optional explicit control route key (`METHOD /path`) when the alphabetical default cannot succeed standalone. */
  controlRoute?: string;
  /** Query parameters for GET routes, keyed by METHOD /path template. Omitted entries keep the bare URL. */
  queries?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** The actor id every builder write is audited under. */
export const BUILDER_ACTOR_ID = 'system:cross-tenant-builder';

/** Runs `fn` in one transaction on the owner pool, with the audit settings set, in the given tenant and legal entity. */
export async function inBuilderTx<T>(
  ctx: CrossTenantContext,
  scope: { tenantId: string; organizationId: string },
  fn: (client: import('pg').PoolClient) => Promise<T>,
): Promise<T> {
  const client = await ctx.ownerPool.connect();
  try {
    await client.query('BEGIN');
    const settings: Record<string, string> = {
      'bos.actor_kind': 'system',
      'bos.actor_id': BUILDER_ACTOR_ID,
      'bos.correlation_id': 'cross-tenant:' + randomUUID(),
      'bos.ip': '',
      'bos.user_agent': '',
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
    };
    for (const [key, value] of Object.entries(settings)) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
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
