import type { TenantWithEntity } from '@bos/db';

export interface CrossTenantContext {
  /** Owner-role pool, for building records only. */
  ownerPool: import('pg').Pool;
  tenantA: TenantWithEntity;
  tenantB: TenantWithEntity;
  /** `app.users.id` of a staff user of tenant A who holds the founder role. */
  userA: string;
}

export interface CrossTenantBuilder {
  /** Route families this builder covers, for example ['/v1/admin/departments']. A family is `familyOf(template)` (match.ts). */
  families: readonly string[];
  /** Creates one record in tenant A and returns the path parameters that address it, for example { id: '...' }. */
  build(ctx: CrossTenantContext): Promise<Readonly<Record<string, string>>>;
  /** Request bodies for write routes, keyed by `METHOD /path` with the path as a template. A route with no entry is sent `{}`. */
  bodies?: Readonly<Record<string, unknown>>;
}

/** The actor id every builder write is audited under. */
export const BUILDER_ACTOR_ID = 'system:cross-tenant-builder';

/** Runs `fn` in one transaction on the owner pool, with the audit settings set, in the given tenant and legal entity. */
export async function inBuilderTx<T>(
  _ctx: CrossTenantContext,
  _scope: { tenantId: string; organizationId: string },
  _fn: (client: import('pg').PoolClient) => Promise<T>,
): Promise<T> {
  throw new Error('not implemented');
}
