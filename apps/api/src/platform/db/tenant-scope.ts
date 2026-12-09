// The tenant every bare statement runs for. db.module.ts's tenantScopedPool asks resolveTenantScope() before each
// statement sent straight to the pool, and opens it with scopedBeginSql() so the tenant setting and BEGIN travel
// in one round trip. Import nothing from ./db.module or ./tx at run time: db.module.ts imports this file.
import { AsyncLocalStorage } from 'node:async_hooks';

import { ctx, currentCorrelationId } from '../tenancy/request-context';

const scopeStore = new AsyncLocalStorage<{ tenantId: string } | { unscoped: string }>();

export class TenantScopeMissingError extends Error {
  readonly code = 'tenant_scope_missing';

  constructor() {
    super('A statement ran with no tenant scope');
    this.name = 'TenantScopeMissingError';
  }
}

/** What a bare statement must do. */
export type TenantScopeDecision =
  { kind: 'tenant'; tenantId: string } | { kind: 'pass' } | { kind: 'missing' };

/** Runs `fn` with `tenantId` as the scope of every bare statement inside it. Wins over the request context. */
export function runWithTenantScope<T>(tenantId: string, fn: () => T): T {
  if (tenantId.trim() === '') throw new Error('tenantId must be a non-empty string');
  return scopeStore.run({ tenantId }, fn);
}

/** Runs `fn` with bare statements passed through unchanged. Only for tables that have no tenant (schema `ops`). */
export function runUnscoped<T>(reason: string, fn: () => T): T {
  if (reason.trim() === '') throw new Error('reason must be a non-empty string');
  return scopeStore.run({ unscoped: reason }, fn);
}

export function resolveTenantScope(): TenantScopeDecision {
  const scope = scopeStore.getStore();
  if (scope !== undefined) {
    return 'tenantId' in scope ? { kind: 'tenant', tenantId: scope.tenantId } : { kind: 'pass' };
  }
  let tenantId: string | undefined;
  try {
    tenantId = ctx().tenantId;
  } catch {
    // No identity bound: outside a request, or before the tenancy interceptor ran.
  }
  if (tenantId !== undefined) return { kind: 'tenant', tenantId };
  if (currentCorrelationId() !== undefined) return { kind: 'missing' };
  // The worker, start-up code and scripts must name a tenant (runWithTenantScope) or a reason (runUnscoped).
  return { kind: 'missing' };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The SQL text that opens a scoped statement. Throws when `tenantId` is not a uuid. */
export function scopedBeginSql(tenantId: string): string {
  // The uuid check is what makes the text safe: the id goes into the SQL so BEGIN and the setting share one round trip.
  if (!UUID.test(tenantId)) throw new Error('tenant scope is not a uuid');
  return `BEGIN; SELECT set_config('bos.tenant_id', '${tenantId}', true)`;
}
