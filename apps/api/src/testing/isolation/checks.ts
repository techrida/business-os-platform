import type { CrossTenantContext } from '../cross-tenant/builder';
import { CACHE_KEY_INVENTORY } from '../../platform/tenancy/cache-keys';

/** The problems of an inventory, one sentence each; empty when every row is sound. */
export function cacheKeyInventoryProblems(
  rows: readonly { prefix: string; tenantScoped: boolean; why: string }[],
): string[] {
  throw new Error('not implemented');
}

/** Every stored file key starts with its own tenant id, and both tenants of `ctx` have at least one stored file. */
export async function assertFileIsolation(ctx: CrossTenantContext): Promise<void> {
  throw new Error('not implemented');
}

/** Every key prefix in `CACHE_KEY_INVENTORY` is tenant-scoped or explains why not. */
export function assertCacheKeyInventory(): void {
  throw new Error('not implemented');
}

/** `line` is one JSON log line whose `tenantId` field equals `tenantId`. */
export function assertLogCarriesTenant(line: string, tenantId: string): void {
  throw new Error('not implemented');
}
