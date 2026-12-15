import type { Permission, RoleKey, Scope } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import {
  PAYOUT_BATCH_EXPORT_JOB,
  PAYOUT_BATCH_OWNER_TYPE,
  PayoutBatchDocumentOwnerPolicy,
  type PayoutBatchHead,
} from './payout-batch-owner.policy';

const scope = { tenantId: 't1', organizationId: 'o1' };
const tx = {} as DbTransaction;

const headOf = (over: Partial<PayoutBatchHead> = {}): PayoutBatchHead => ({
  status: 'draft',
  containsSalary: false,
  tenantId: 't1',
  organizationId: 'o1',
  ...over,
});

function principalWith(
  grants: readonly [Permission, Scope][],
  roles: readonly RoleKey[] = ['finance'],
): Principal {
  return {
    userId: 'u1',
    zitadelUserId: 'z1',
    tenantId: 't1',
    organizationId: 'o1',
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'idp1',
    roles: [...roles],
    departmentId: null,
    status: 'active',
    grants: new Map(grants),
  };
}

function inPrincipal<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('test-batch-policy', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

describe('PayoutBatchDocumentOwnerPolicy', () => {
  it('O1 a normal batch file is readable', async () => {
    const policy = new PayoutBatchDocumentOwnerPolicy(() => Promise.resolve(headOf()));
    expect(policy.ownerType).toBe(PAYOUT_BATCH_OWNER_TYPE);
    expect(policy.readPermission).toBe('payables.payout.record');
    expect(policy.allowedMime).toEqual(['text/csv']);
    const p = principalWith([['payables.payout.record', 'all']], ['accountant']);
    const ref = await inPrincipal(p, () => policy.resource(scope, 'b1'));
    expect(ref).toEqual({ tenantId: 't1', organizationId: 'o1', sodUserIds: [] });
  });

  it('O2 a salary file is hidden from finance users without the payroll permission', async () => {
    const policy = new PayoutBatchDocumentOwnerPolicy(() =>
      Promise.resolve(headOf({ containsSalary: true })),
    );
    const p = principalWith(
      [
        ['documents.read', 'all'],
        ['payables.payout.record', 'all'],
      ],
      ['accountant'],
    );
    const ref = await inPrincipal(p, () => policy.resource(scope, 'b1'));
    expect(ref).toBeNull();
  });

  it('O3 a salary file is readable with the payroll permission', async () => {
    const policy = new PayoutBatchDocumentOwnerPolicy(() =>
      Promise.resolve(headOf({ containsSalary: true })),
    );
    const p = principalWith(
      [
        ['documents.read', 'all'],
        ['payroll.payout.read', 'all'],
      ],
      ['founder'],
    );
    const ref = await inPrincipal(p, () => policy.resource(scope, 'b1'));
    expect(ref).toEqual({ tenantId: 't1', organizationId: 'o1', sodUserIds: [] });
  });

  it('O4 a server job reads without a principal', async () => {
    const policy = new PayoutBatchDocumentOwnerPolicy(() =>
      Promise.resolve(headOf({ containsSalary: true })),
    );
    expect(await policy.resource(scope, 'b1')).toEqual({
      tenantId: 't1',
      organizationId: 'o1',
      sodUserIds: [],
    });
  });

  it('O5 only the export job may add the file, and only before confirm', async () => {
    const draft = new PayoutBatchDocumentOwnerPolicy(() =>
      Promise.resolve(headOf({ status: 'draft' })),
    );
    const exported = new PayoutBatchDocumentOwnerPolicy(() =>
      Promise.resolve(headOf({ status: 'exported' })),
    );
    const confirmed = new PayoutBatchDocumentOwnerPolicy(() =>
      Promise.resolve(headOf({ status: 'confirmed' })),
    );
    const cancelled = new PayoutBatchDocumentOwnerPolicy(() =>
      Promise.resolve(headOf({ status: 'cancelled' })),
    );
    const job = { kind: 'system' as const, id: `system:${PAYOUT_BATCH_EXPORT_JOB}` };
    expect(await draft.allowsSystemActor(scope, 'b1', job, tx)).toBe(true);
    expect(await exported.allowsSystemActor(scope, 'b1', job, tx)).toBe(true);
    expect(await confirmed.allowsSystemActor(scope, 'b1', job, tx)).toBe(false);
    expect(await cancelled.allowsSystemActor(scope, 'b1', job, tx)).toBe(false);
    expect(
      await draft.allowsSystemActor(scope, 'b1', { kind: 'system', id: 'system:other' }, tx),
    ).toBe(false);
    expect(await draft.allowsSystemActor(scope, 'b1', { kind: 'user', id: 'u1' }, tx)).toBe(false);
  });

  it('O6 nobody attaches a file by hand', async () => {
    const policy = new PayoutBatchDocumentOwnerPolicy(() => Promise.resolve(headOf()));
    expect(await policy.canAttach()).toBe(false);
  });
});
