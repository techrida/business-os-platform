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
    if (row.why.trim().length < 20) {
      problems.push(`${row.prefix}: say why in at least 20 characters`);
    }
  }
  return problems;
}

/** Every stored file key starts with its own tenant id, and both tenants of `ctx` have at least one stored file. */
export async function assertFileIsolation(ctx: CrossTenantContext): Promise<void> {
  // The owner role reads every tenant, and no tenant filter here: a restored copy may hold more than two tenants.
  const stray = await ctx.ownerPool.query<{ id: string; tenant_id: string; storage_key: string }>(
    `SELECT id, tenant_id::text AS tenant_id, storage_key
       FROM app.document_versions
      WHERE split_part(storage_key, '/', 1) <> tenant_id::text
      ORDER BY id
      LIMIT 20`,
  );
  if (stray.rows.length > 0) {
    const listed = stray.rows.map((r) => `${r.id} (${r.storage_key})`).join(', ');
    throw new Error(
      `file isolation: ${stray.rows.length} stored file(s) outside their tenant folder: ${listed}`,
    );
  }
  const tenants = [ctx.tenantA.tenantId, ctx.tenantB.tenantId];
  const withFiles = await ctx.ownerPool.query<{ tenant_id: string }>(
    `SELECT tenant_id::text AS tenant_id FROM app.document_versions WHERE tenant_id = ANY($1::uuid[]) GROUP BY tenant_id`,
    [tenants],
  );
  const found = new Set(withFiles.rows.map((r) => r.tenant_id));
  for (const tenantId of tenants) {
    if (!found.has(tenantId)) {
      throw new Error(
        `file isolation: tenant ${tenantId} has no stored file, so the check proves nothing`,
      );
    }
  }
}

/** Every key prefix in `CACHE_KEY_INVENTORY` is tenant-scoped or explains why not. */
export function assertCacheKeyInventory(): void {
  const problems = cacheKeyInventoryProblems(CACHE_KEY_INVENTORY);
  if (problems.length > 0) throw new Error('cache key inventory: ' + problems.join('; '));
}

/** `line` is one JSON log line whose `tenantId` field equals `tenantId`. */
export function assertLogCarriesTenant(line: string, tenantId: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error(`log line is not JSON: ${line.slice(0, 200)}`);
  }
  const got = (parsed as { tenantId?: unknown }).tenantId;
  if (got !== tenantId) {
    throw new Error(`log line carries tenantId ${String(got)}, expected ${tenantId}`);
  }
}
