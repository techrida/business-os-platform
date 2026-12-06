import { describe, expect, it } from 'vitest';

import { bindIdentity, runWithRequestStore } from '../tenancy/request-context';
import {
  resolveTenantScope,
  runUnscoped,
  runWithTenantScope,
  scopedBeginSql,
} from './tenant-scope';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

function identity(tenantId: string) {
  return {
    tenantId,
    organizationId: '33333333-3333-4333-8333-333333333333',
    orgKind: 'staff' as const,
    partyId: null,
    idpOrgId: '99999999-9999-4999-8999-999999999999',
    userId: 'user-1',
    roles: ['admin'],
    departmentId: null,
    tokenExp: 1_900_000_000,
  };
}

describe('resolveTenantScope', () => {
  it('an explicit scope wins over the request context', () => {
    const decision = runWithRequestStore('corr-s1', () => {
      bindIdentity(identity(TENANT_A));
      return runWithTenantScope(TENANT_B, () => resolveTenantScope());
    });
    expect(decision).toEqual({ kind: 'tenant', tenantId: TENANT_B });
  });

  it('a bound request gives its tenant', () => {
    const decision = runWithRequestStore('corr-s2', () => {
      bindIdentity(identity(TENANT_A));
      return resolveTenantScope();
    });
    expect(decision).toEqual({ kind: 'tenant', tenantId: TENANT_A });
  });

  it('a request with no identity is missing', () => {
    const decision = runWithRequestStore('corr-s3', () => resolveTenantScope());
    expect(decision).toEqual({ kind: 'missing' });
  });

  it('outside a request and outside a scope the decision is missing', () => {
    expect(resolveTenantScope()).toEqual({ kind: 'missing' });
  });

  it('runUnscoped passes even inside an unbound request', () => {
    const decision = runWithRequestStore('corr-s5', () =>
      runUnscoped('x', () => resolveTenantScope()),
    );
    expect(decision).toEqual({ kind: 'pass' });
  });
});

describe('scopedBeginSql', () => {
  it.each(['', 'x', "a'; DROP TABLE x; --", `${TENANT_A} `])(
    'scopedBeginSql refuses anything but a uuid (%j)',
    (value) => {
      expect(() => scopedBeginSql(value)).toThrow('tenant scope is not a uuid');
    },
  );

  it('scopedBeginSql gives the begin text for a uuid', () => {
    expect(scopedBeginSql(TENANT_A)).toBe(
      `BEGIN; SELECT set_config('bos.tenant_id', '${TENANT_A}', true)`,
    );
  });
});
