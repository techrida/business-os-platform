// Shutdown frees the identity leases this process holds. It runs outside any request or job, so each release must
// enter the held lease's tenant scope itself: a bare statement there is refused with tenant_scope_missing (X-T05).
// Real: withFounderRemovalLease, releaseHeldFounderLeases, the tenant scope. Faked: the store.
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type TenantScopeDecision, resolveTenantScope } from '../db/tenant-scope';
import {
  releaseHeldFounderLeases,
  resetFounderLeaseShutdown,
  withFounderRemovalLease,
} from './identity-reconcile';
import type { UsersStore } from './users.store';

const TENANT = '00000000-0000-4000-8000-0000000000d1';

function leaseStore(release: () => Promise<void>) {
  const seen: TenantScopeDecision[] = [];
  const store = {
    claimFounderLeaseWithOrigin: vi.fn(() =>
      Promise.resolve({ claimed: true, ttlTakeover: false }),
    ),
    outstandingFounderRemoval: vi.fn(() => Promise.resolve(null)),
    releaseFounderLease: vi.fn(() => {
      seen.push(resolveTenantScope());
      return release();
    }),
  };
  return {
    store: store as unknown as UsersStore,
    seen,
    releaseFounderLease: store.releaseFounderLease,
  };
}

/** Holds a lease for TENANT until `done()` is called; resolves once the lease is taken. */
async function holdLease(store: UsersStore) {
  let done: () => void = () => undefined;
  let taken: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (taken = resolve));
  const running = withFounderRemovalLease(
    store,
    TENANT,
    () =>
      new Promise<void>((resolve) => {
        done = resolve;
        taken();
      }),
    60_000,
  );
  await held;
  return { done: () => done(), running };
}

afterEach(() => {
  resetFounderLeaseShutdown();
  vi.restoreAllMocks();
});

describe('releaseHeldFounderLeases', () => {
  it("frees each held lease inside that lease's tenant scope", async () => {
    const { store, seen } = leaseStore(() => Promise.resolve());
    const lease = await holdLease(store);

    await releaseHeldFounderLeases();

    expect(seen[0]).toEqual({ kind: 'tenant', tenantId: TENANT });
    lease.done();
    await lease.running;
  });

  it('logs a release that fails, with its tenant, and still never throws', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { store } = leaseStore(() => Promise.reject(new Error('db down')));
    const lease = await holdLease(store);

    await expect(releaseHeldFounderLeases()).resolves.toBeUndefined();

    expect(warn.mock.calls.some(([message]) => String(message).includes(TENANT))).toBe(true);
    lease.done();
    await lease.running;
  });
});
