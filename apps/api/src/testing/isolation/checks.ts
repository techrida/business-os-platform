import type { CrossTenantContext } from '../cross-tenant/builder';
import { CACHE_KEY_INVENTORY } from '../../platform/tenancy/cache-keys';

/** The problems of an inventory, one sentence each; empty when every row is sound. */
export function cacheKeyInventoryProblems(
  rows: readonly { prefix: string; tenantScoped: boolean; why: string }[],
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.prefix)) problems.push(`${row.prefix}: listed twice`);
    seen.add(row.prefix);
    if (row.prefix.trim() === '') problems.push('(empty prefix): a row has no prefix');
    if (row.tenantScoped && !row.prefix.startsWith('t:<tenantId>:')) {
      problems.push(`${row.prefix}: a tenant-scoped prefix must start with t:<tenantId>:`);
    }
    if (!row.tenantScoped && row.prefix.startsWith('t:')) {
      problems.push(`${row.prefix}: starts with t: but is marked not tenant-scoped`);
    }
    if (row.why.trim().length < 20) problems.push(`${row.prefix}: say why in at least 20 characters`);
  }
  return problems;
}

/** Every stored file key starts with its own tenant id, and both tenants of `ctx` have at least one stored file. */
export async function assertFileIsolation(ctx: CrossTenantContext): Promise<void> {
  throw new Error('not implemented');
}

/** Every key prefix in `CACHE_KEY_INVENTORY` is tenant-scoped or explains why not. */
export function assertCacheKeyInventory(): void {
  const problems = cacheKeyInventoryProblems(CACHE_KEY_INVENTORY);
  if (problems.length > 0) throw new Error('cache key inventory: ' + problems.join('; '));
}

/** `line` is one JSON log line whose `tenantId` field equals `tenantId`. */
export function assertLogCarriesTenant(line: string, tenantId: string): void {
  throw new Error('not implemented');
}
