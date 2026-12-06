// The tenant every bare statement runs for. db.module.ts's tenantScopedPool asks resolveTenantScope() before each
// statement sent straight to the pool, and opens it with scopedBeginSql() so the tenant setting and BEGIN travel
// in one round trip. Import nothing from ./db.module or ./tx at run time: db.module.ts imports this file.

export class TenantScopeMissingError extends Error {
  readonly code = 'tenant_scope_missing';

  constructor() {
    super('A statement ran with no tenant scope');
    this.name = 'TenantScopeMissingError';
  }
}

/** What a bare statement must do. */
export type TenantScopeDecision =
  | { kind: 'tenant'; tenantId: string }
  | { kind: 'pass' }
  | { kind: 'missing' };

/** Runs `fn` with `tenantId` as the scope of every bare statement inside it. Wins over the request context. */
export function runWithTenantScope<T>(tenantId: string, fn: () => T): T {
  void tenantId;
  void fn;
  throw new Error('not implemented');
}

/** Runs `fn` with bare statements passed through unchanged. Only for tables that have no tenant (schema `ops`). */
export function runUnscoped<T>(reason: string, fn: () => T): T {
  void reason;
  void fn;
  throw new Error('not implemented');
}

export function resolveTenantScope(): TenantScopeDecision {
  throw new Error('not implemented');
}

/** The SQL text that opens a scoped statement. Throws when `tenantId` is not a uuid. */
export function scopedBeginSql(tenantId: string): string {
  void tenantId;
  throw new Error('not implemented');
}
