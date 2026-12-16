import { ACCOUNT_LOCKOUT } from '@bos/contracts';
import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import type { DbTransaction } from '../db/db.module';
import { runWithTenantScope } from '../db/tenant-scope';
import { systemActor, withTx } from '../db/tx';
import { resetFounderLeaseShutdown, withFounderRemovalLease } from './identity-reconcile';
import { UserLocks } from './user-locks';
import { UserMirror, UserSyncContendedError } from './user-mirror';
import { lockoutPinnedCursor, REOPEN_INVITES_DONE, type UsersSyncData } from './users.constants';
import {
  CUST_IDP,
  CUST_ZORG,
  FakeSignOutMarks,
  FakeUsersStore,
  FakeZitadel,
  STAFF_IDP,
  STAFF_ORG,
  STAFF_ZORG,
  TENANT,
  fakeDb,
  fakeQueue,
  zUser,
} from './users.fakes';
import { statusFromState } from './zitadel-admin.client';

let store: FakeUsersStore;
let zitadel: FakeZitadel;
let queue: ReturnType<typeof fakeQueue>;
let db: ReturnType<typeof fakeDb>;
let mirror: UserMirror;
let signOuts: FakeSignOutMarks;
const scope = { tenantId: TENANT, organizationId: STAFF_ORG };
const tx = {} as DbTransaction;

beforeEach(() => {
  store = new FakeUsersStore();
  zitadel = new FakeZitadel();
  queue = fakeQueue();
  db = fakeDb();
  signOuts = new FakeSignOutMarks();
  mirror = new UserMirror(
    db,
    store,
    zitadel.asClient(),
    queue as unknown as Queue<UsersSyncData>,
    signOuts,
  );
});

describe('UserMirror.syncUser', () => {
  it('inserts the user and mirrors grants, bumping authz once', async () => {
    zitadel.users.set('z1', zUser('z1'));
    zitadel.grants.set('z1', ['finance', 'accountant']);

    expect(await mirror.syncUser('z1')).toBe(true);
    const row = store.users[0];
    expect(row).toMatchObject({ zitadelUserId: 'z1', email: 'z1@techrida.test', status: 'active' });
    expect(await store.rolesOf(db, TENANT, row!.id)).toEqual(['accountant', 'finance']);
    expect(store.authzBumps).toBe(1);
    expect(db.txCount).toBe(1);
    // A staff user created by sync gets the bootstrap membership (ADR 0027 section 3).
    expect(await store.membershipsOf(db, TENANT, row!.id)).toEqual([
      { organizationId: STAFF_ORG, isDefault: true, roleKeys: null, departmentId: null },
    ]);

    // A second sync with nothing new changes nothing and does not bump authz again.
    expect(await mirror.syncUser('z1')).toBe(false);
    expect(store.authzBumps).toBe(1);
  });

  it('updates name and status, and leaves a user ZITADEL does not return unchanged', async () => {
    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
    zitadel.users.set('z1', zUser('z1', { displayName: 'Renamed', status: 'inactive' }));
    expect(await mirror.syncUser('z1')).toBe(true);
    expect(store.users[0]).toMatchObject({ displayName: 'Renamed', status: 'inactive' });

    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
    // Not returned can mean "not visible to the provisioner" (another org): never deactivate on it.
    zitadel.users.delete('z1');
    expect(await mirror.syncUser('z1')).toBe(false);
    expect(store.users[0]?.status).toBe('active');
  });

  it('bumps authz when a status change disables or re-enables a user, so the per-request user cache drops it at once (U20a2-Q10)', async () => {
    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
    const base = store.authzBumps;

    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));
    await mirror.syncUser('z1');
    expect(store.authzBumps).toBe(base + 1);

    // A rename alone does not bump: only a status change reaches request authorisation.
    zitadel.users.set('z1', zUser('z1', { status: 'inactive', displayName: 'Renamed' }));
    await mirror.syncUser('z1');
    expect(store.authzBumps).toBe(base + 1);

    zitadel.users.set('z1', zUser('z1', { status: 'active', displayName: 'Renamed' }));
    await mirror.syncUser('z1');
    expect(store.authzBumps).toBe(base + 2);
  });

  it('skips a user whose org has no app.idp_orgs row', async () => {
    zitadel.users.set('z9', zUser('z9', { orgId: 'z-unknown' }));
    expect(await mirror.syncUser('z9')).toBe(false);
    expect(store.users).toHaveLength(0);
    expect(db.txCount).toBe(0);
  });
});

describe('UserMirror.reconcile', () => {
  it('upserts every listed user across pages and deactivates the missing ones', async () => {
    // Two local users: one still in ZITADEL (renamed there), one gone.
    zitadel.users.set('keep', zUser('keep'));
    zitadel.users.set('gone', zUser('gone'));
    await mirror.syncUser('keep');
    await mirror.syncUser('gone');
    // Gone from the list, and ZITADEL itself says inactive when asked about it directly.
    zitadel.users.set('gone', zUser('gone', { status: 'inactive' }));
    zitadel.hiddenFromList.add('gone');
    zitadel.users.set('keep', zUser('keep', { displayName: 'Keep Renamed' }));
    // Three more new users, so the pass needs two pages of two.
    for (const id of ['a', 'b', 'c']) zitadel.users.set(id, zUser(id));
    zitadel.grants.set('a', ['sales']);

    const result = await mirror.reconcile();

    expect(result).toEqual({ scanned: 4, changed: 5 }); // keep renamed, a, b, c inserted, gone deactivated
    const byZ = (z: string) => store.users.find((u) => u.zitadelUserId === z);
    expect(byZ('keep')?.displayName).toBe('Keep Renamed');
    expect(byZ('gone')?.status).toBe('inactive');
    expect(byZ('c')?.status).toBe('active');
    expect(await mirror.userIdsWithRole(scope, 'sales')).toEqual([byZ('a')?.id]);
    // The pass finished, so the cursor is back at the start for the next run.
    expect(store.cursors.get(`users.reconcile:${STAFF_ZORG}`)).toBe('0');

    expect(await mirror.reconcile()).toEqual({ scanned: 4, changed: 0 });
  });

  it('a second Management user who never signed in holds the role after one reconcile pass', async () => {
    zitadel.users.set('m1', zUser('m1'));
    zitadel.users.set('m2', zUser('m2'));
    zitadel.grants.set('m1', ['management']);
    zitadel.grants.set('m2', ['management']);

    await mirror.reconcile();

    const byZ = (z: string) => store.users.find((u) => u.zitadelUserId === z);
    expect((await mirror.userIdsWithRole(scope, 'management')).sort()).toEqual(
      [byZ('m1')?.id, byZ('m2')?.id].sort(),
    );
    expect(byZ('m1')?.status).toBe('active');
    expect(byZ('m2')?.status).toBe('active');
  });

  it('deactivates nobody when the listing fails or resumes mid-org', async () => {
    zitadel.users.set('x', zUser('x'));
    await mirror.syncUser('x');
    zitadel.users.set('x', zUser('x', { status: 'inactive' }));
    zitadel.hiddenFromList.add('x');

    zitadel.failListFor.add(STAFF_ZORG);
    expect(await mirror.reconcile()).toEqual({ scanned: 0, changed: 0 });
    expect(store.users[0]?.status).toBe('active');

    // A resumed run (cursor saved mid-way) is a partial pass: upsert only.
    zitadel.failListFor.clear();
    zitadel.users.set('y', zUser('y'));
    store.cursors.set(`users.reconcile:${STAFF_ZORG}`, '1');
    await mirror.reconcile();
    expect(store.users.find((u) => u.zitadelUserId === 'x')?.status).toBe('active');
    // ...and the following full pass does deactivate.
    await mirror.reconcile();
    expect(store.users.find((u) => u.zitadelUserId === 'x')?.status).toBe('inactive');
  });

  it('refuses to deactivate an entire org on an empty listing', async () => {
    zitadel.users.set('x', zUser('x'));
    await mirror.syncUser('x');
    // ZITADEL says inactive when asked directly, so only the empty-listing guard keeps x active.
    zitadel.users.set('x', zUser('x', { status: 'inactive' }));
    zitadel.hiddenFromList.add('x');
    expect(await mirror.reconcile()).toEqual({ scanned: 0, changed: 0 });
    expect(store.users[0]?.status).toBe('active');
  });
});

/** Seeds local rows for `ids` (active), then makes ZITADEL report each as `state` yet omit it from the list. */
async function unlistedLocals(ids: string[], state: ZitadelUserState = 'inactive') {
  for (const id of ids) {
    zitadel.users.set(id, zUser(id));
    await mirror.syncUser(id);
    zitadel.users.set(id, zUser(id, { status: state }));
    zitadel.hiddenFromList.add(id);
  }
}
type ZitadelUserState = ReturnType<typeof zUser>['status'];

const statusOf = (z: string) => store.users.find((u) => u.zitadelUserId === z)?.status;

describe('UserMirror.reconcile paging safeguards (R8)', () => {
  beforeEach(async () => {
    // One local user ZITADEL calls inactive but never lists: only a paging abort keeps it active.
    await unlistedLocals(['gone']);
    for (const id of ['a', 'b', 'c', 'd', 'e']) zitadel.users.set(id, zUser(id));
    zitadel.getUserCalls = []; // the seeding above called getUser; only the pass's calls count
  });

  it('aborts with no deactivations when ZITADEL ignores the offset', async () => {
    zitadel.ignoreOffset = true;
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await mirror.reconcile();
    expect(statusOf('gone')).toBe('active');
    expect(zitadel.getUserCalls).not.toContain('gone');
    expect(errors).toHaveBeenCalled();
    // The next run starts the org over instead of resuming from a cursor the server ignored.
    expect(store.cursors.get(`users.reconcile:${STAFF_ZORG}`)).toBe('0');
    errors.mockRestore();
  });

  it('aborts when the collected users do not match totalResult', async () => {
    zitadel.totalOverride = 12; // ZITADEL says 12 users, the walk collected 5
    await mirror.reconcile();
    expect(statusOf('gone')).toBe('active');
    expect(zitadel.getUserCalls).not.toContain('gone');
  });

  it('trusts the walk when totalResult is absent, then still confirms each candidate', async () => {
    zitadel.omitTotal = true;
    await mirror.reconcile();
    expect(zitadel.getUserCalls).toContain('gone');
    expect(statusOf('gone')).toBe('inactive');
  });

  it('aborts with an error at the page cap and deactivates nobody', async () => {
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await mirror.reconcile({ maxPages: 2 }); // 5 users at 2 per page need 3 pages
    expect(statusOf('gone')).toBe('active');
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('page cap'));
    errors.mockRestore();
  });
});

describe('UserMirror.reconcile deactivation safeguards (R8, R18)', () => {
  const HIDDEN = ['h1', 'h2', 'h3', 'h4', 'h5'];

  it('deactivates at most the per-pass cap, and stops there', async () => {
    zitadel.users.set('live', zUser('live'));
    await unlistedLocals(HIDDEN);
    const warns = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await mirror.reconcile({ maxDeactivations: 2 });

    expect(HIDDEN.filter((z) => statusOf(z) === 'inactive')).toHaveLength(2);
    expect(warns).toHaveBeenCalledWith(expect.stringContaining('cap'));
    warns.mockRestore();
    // The next pass picks up the rest.
    await mirror.reconcile({ maxDeactivations: 2 });
    expect(HIDDEN.filter((z) => statusOf(z) === 'inactive')).toHaveLength(4);
  });

  it('bumps authz once for each user it deactivates (U20a2-Q10)', async () => {
    zitadel.users.set('live', zUser('live'));
    await unlistedLocals(['off']);
    const before = store.authzBumps;
    await mirror.reconcile();
    expect(statusOf('off')).toBe('inactive');
    expect(store.authzBumps).toBeGreaterThan(before);
  });

  it('deactivates only on a definite inactive answer from getUser', async () => {
    zitadel.users.set('live', zUser('live'));
    await unlistedLocals(['off']);
    await unlistedLocals(['locked']); // a locked ZITADEL user maps to inactive
    await unlistedLocals(['alive'], 'active');
    await unlistedLocals(['odd'], null); // ZITADEL state we do not recognise
    await unlistedLocals(['ghost']);
    zitadel.users.delete('ghost'); // not found: maybe just invisible to the provisioner token
    const warns = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await mirror.reconcile();

    expect(statusOf('off')).toBe('inactive');
    expect(statusOf('locked')).toBe('inactive');
    expect(statusOf('alive')).toBe('active');
    expect(statusOf('odd')).toBe('active');
    expect(statusOf('ghost')).toBe('active');
    expect(warns).toHaveBeenCalledWith(expect.stringContaining('odd'));
    warns.mockRestore();
  });

  it('never deactivates a user created or invited after the pass started', async () => {
    for (const id of ['live', 'live2', 'live3']) zitadel.users.set(id, zUser(id));
    // While the pass walks page 2, an admin invites one user and another appears with a creation
    // date after the pass start. Their local rows exist (invite/JIT) but the list never showed them.
    zitadel.onListUsers = (call) => {
      if (call !== 2) return;
      zitadel.users.set('late-invited', zUser('late-invited', { status: 'invited' }));
      zitadel.users.set(
        'late-odd',
        zUser('late-odd', { status: 'inactive', createdAt: new Date() }),
      );
      for (const id of ['late-invited', 'late-odd']) {
        zitadel.hiddenFromList.add(id);
        void store.insertUser(tx, scope, {
          zitadelUserId: id,
          idpOrgId: STAFF_IDP,
          email: null,
          displayName: null,
          status: 'active',
        });
      }
    };

    await mirror.reconcile();

    expect(statusOf('late-invited')).toBe('active');
    // Even a contrived inactive answer does not count: the user is newer than the pass.
    expect(statusOf('late-odd')).toBe('active');
  });
});

describe('Strict ZITADEL state mapping (R18)', () => {
  it('maps only explicit states; anything else is unknown (null)', () => {
    expect(statusFromState('USER_STATE_ACTIVE')).toBe('active');
    expect(statusFromState('USER_STATE_INITIAL')).toBe('invited');
    expect(statusFromState('USER_STATE_INACTIVE')).toBe('inactive');
    expect(statusFromState('USER_STATE_LOCKED')).toBe('inactive');
    for (const unknown of ['USER_STATE_UNSPECIFIED', '', 'USER_STATE_DELETED', 'WHATEVER']) {
      expect(statusFromState(unknown)).toBeNull();
    }
  });

  it('leaves an existing user unchanged, and inserts no new one, on an unknown state', async () => {
    zitadel.users.set('known', zUser('known'));
    await mirror.syncUser('known');
    const warns = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    zitadel.users.set('known', zUser('known', { status: null, displayName: 'Renamed' }));
    zitadel.users.set('fresh', zUser('fresh', { status: null }));
    expect(await mirror.syncUser('known')).toBe(false);
    expect(await mirror.syncUser('fresh')).toBe(false);
    await mirror.reconcile();

    expect(store.users.find((u) => u.zitadelUserId === 'known')).toMatchObject({
      status: 'active',
      displayName: 'User known',
    });
    expect(store.users.find((u) => u.zitadelUserId === 'fresh')).toBeUndefined();
    expect(warns).toHaveBeenCalledWith(expect.stringContaining('unknown state'));
    warns.mockRestore();
  });
});

describe('UserMirror as the UserDirectory backend', () => {
  it('resolve() JIT-creates a staff user with one default membership, once, and enqueues users.sync', async () => {
    const i = { zitadelUserId: 'jit', tenantId: TENANT, idpOrgId: STAFF_IDP };
    const first = await mirror.resolve(i);
    expect(first).toEqual({
      userId: store.users[0]?.id,
      status: 'active',
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
      memberships: [
        { organizationId: STAFF_ORG, isDefault: true, roleKeys: null, departmentId: null },
      ],
    });
    expect(store.users[0]).not.toHaveProperty('organizationId');
    expect(queue.added).toEqual([{ name: 'users.sync', data: { zitadelUserId: 'jit' } }]);
    // The user row and its membership went through one withTx.
    expect(db.txCount).toBe(1);

    expect(await mirror.resolve(i)).toEqual(first);
    expect(store.users).toHaveLength(1);
    expect(queue.added).toHaveLength(1);
  });

  it('setRoles calls ZITADEL outside any tx, then writes the mirror, and 404s outside the scope', async () => {
    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
    const id = store.users[0]!.id;
    const openDuringZitadel: number[] = [];
    const realSetGrants = zitadel.setGrants.bind(zitadel);
    vi.spyOn(zitadel, 'setGrants').mockImplementation((...args) => {
      openDuringZitadel.push(db.open);
      return realSetGrants(...args);
    });

    await mirror.setRoles(scope, systemActor('test'), id, ['finance']);
    expect(openDuringZitadel).toEqual([0]);
    expect(zitadel.setGrantsCalls).toEqual([
      { userId: 'z1', orgId: STAFF_ZORG, roles: ['finance'] },
    ]);
    expect(await store.rolesOf(db, TENANT, id)).toEqual(['finance']);
    expect(await mirror.userIdsWithRole(scope, 'finance')).toEqual([id]);

    // Users are tenant-scoped, so only another tenant is "outside the scope".
    const otherScope = {
      tenantId: '00000000-0000-4000-8000-0000000000bb',
      organizationId: STAFF_ORG,
    };
    await expect(mirror.setRoles(otherScope, systemActor('test'), id, [])).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('setRoles replays nothing into ZITADEL when the row changes meanwhile; the person is closed and flagged (round 3)', async () => {
    zitadel.users.set('z1', zUser('z1'));
    zitadel.grants.set('z1', ['accountant']);
    await mirror.syncUser('z1');
    const id = store.users[0]!.id;

    // Concurrent edit changes the user row while ZITADEL is being called.
    const realSetGrants = zitadel.setGrants.bind(zitadel);
    vi.spyOn(zitadel, 'setGrants').mockImplementationOnce(async (...args) => {
      await realSetGrants(...args);
      const row = store.users[0]!;
      await store.updateUser(tx, id, {
        email: row.email,
        displayName: 'Changed Meanwhile',
        status: row.status,
      });
    });

    const conflict = await mirror
      .setRoles(scope, systemActor('test'), id, ['finance'])
      .catch((e: unknown) => e);
    expect(conflict).toBeInstanceOf(ConflictException);
    expect((conflict as ConflictException).getResponse()).toMatchObject({ code: 'conflict' });
    expect(zitadel.setGrantsCalls).toEqual([
      { userId: 'z1', orgId: STAFF_ZORG, roles: ['finance'] },
    ]);
    expect(store.users[0]).toMatchObject({ identityReviewRequired: true });
    expect(store.users[0]!.status).not.toBe('active');
  });

  it('setRoles never re-grants or strips after a concurrent role conflict (a console change); the person is denied (round 3)', async () => {
    zitadel.users.set('z1', zUser('z1'));
    zitadel.grants.set('z1', ['accountant']);
    await mirror.syncUser('z1');
    const id = store.users[0]!.id;

    const realSetGrants = zitadel.setGrants.bind(zitadel);
    vi.spyOn(zitadel, 'setGrants').mockImplementationOnce(async (...args) => {
      await realSetGrants(...args);
      await store.replaceRoles(tx, scope, id, ['sales']);
    });

    const conflict = await mirror
      .setRoles(scope, systemActor('test'), id, ['finance'])
      .catch((e: unknown) => e);
    expect(conflict).toBeInstanceOf(ConflictException);
    expect(zitadel.setGrantsCalls).toEqual([
      { userId: 'z1', orgId: STAFF_ZORG, roles: ['finance'] },
    ]);
    expect(store.users[0]).toMatchObject({ identityReviewRequired: true });
    expect(store.users[0]!.status).not.toBe('active');
    // A later sync never reopens the flagged row.
    await mirror.syncUser('z1');
    expect(store.users[0]!.status).not.toBe('active');
    expect(store.users[0]).toMatchObject({ identityReviewRequired: true });
  });

  it.each([
    {
      label: 'added role -> keeps the added role in ZITADEL, no strip',
      initial: ['accountant'] as const,
      requested: ['accountant', 'founder'] as const,
      expectedZitadel: ['accountant', 'founder'],
      expectedCalls: 1,
    },
    {
      label: 'replace (add + remove) -> no strip and no re-add',
      initial: ['accountant'] as const,
      requested: ['founder'] as const,
      expectedZitadel: ['founder'],
      expectedCalls: 1,
    },
    {
      label: 'pure removal -> leaves the smaller set',
      initial: ['accountant', 'sales'] as const,
      requested: ['sales'] as const,
      expectedZitadel: ['sales'],
      expectedCalls: 1,
    },
  ])(
    'setRoles when the caller grant is revoked before phase C and a sync during phase B is held off by the lease: $label (denied, no compensation)',
    async ({ initial, requested, expectedZitadel, expectedCalls }) => {
      zitadel.users.set('z1', zUser('z1'));
      zitadel.grants.set('z1', [...initial]);
      await mirror.syncUser('z1');
      const id = store.users[0]!.id;

      let revoked = false;
      const realSetGrants = zitadel.setGrants.bind(zitadel);
      vi.spyOn(zitadel, 'setGrants').mockImplementationOnce(async (...args) => {
        await realSetGrants(...args);
        // A webhook sync cannot mirror the phase-B grants now: the role set holds the tenant's lease (R6E). The caller's
        // grant is revoked before phase C.
        await expect(mirror.syncUser('z1')).rejects.toBeInstanceOf(UserSyncContendedError);
        revoked = true;
      });

      const error = await mirror
        .setRoles(scope, systemActor('test'), id, [...requested], () => {
          if (revoked) return Promise.reject(new ForbiddenException('revoked'));
          return Promise.resolve();
        })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect(zitadel.setGrantsCalls).toHaveLength(expectedCalls);
      expect(zitadel.grants.get('z1')).toEqual(expectedZitadel);
      expect(store.users[0]).toMatchObject({ identityReviewRequired: true });
      expect(store.users[0]!.status).not.toBe('active');
    },
  );
});

describe('Bootstrap rule (ADR 0027 section 3)', () => {
  it('gives a portal user no membership, on JIT and on sync', async () => {
    const jit = await mirror.resolve({
      zitadelUserId: 'p1',
      tenantId: TENANT,
      idpOrgId: CUST_IDP,
    });
    expect(jit).toMatchObject({ idpOrgId: CUST_IDP, memberships: [] });

    zitadel.users.set('p2', zUser('p2', { orgId: CUST_ZORG }));
    expect(await mirror.syncUser('p2')).toBe(true);
    const p2 = store.users.find((u) => u.zitadelUserId === 'p2');
    expect(p2?.idpOrgId).toBe(CUST_IDP);
    expect(store.memberships).toHaveLength(0);
  });

  it('keeps admin paths on staff users: setRoles 404s on a portal user and list omits them', async () => {
    zitadel.users.set('p3', zUser('p3', { orgId: CUST_ZORG }));
    await mirror.syncUser('p3');
    const portal = store.users.find((u) => u.zitadelUserId === 'p3')!;
    await expect(
      mirror.setRoles(scope, systemActor('test'), portal.id, ['finance']),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(zitadel.setGrantsCalls).toEqual([]);
    expect(await mirror.list(scope, { limit: 10 })).toEqual({ rows: [], total: 0 });
  });

  it('does not add a default membership to a staff user who already has one', async () => {
    const first = await mirror.resolve({
      zitadelUserId: 's1',
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
    });
    zitadel.users.set('s1', zUser('s1'));
    await mirror.syncUser('s1');
    expect(store.memberships.filter((m) => m.userId === first.userId)).toHaveLength(1);
  });
});

describe('UserMirror.resolve on an accepted invite', () => {
  it('turns an invited row active on the first verified request and asks for a sync', async () => {
    const userId = await withTx(db, scope, systemActor('test'), async (tx) => {
      const id = await store.insertUser(tx, scope, {
        zitadelUserId: 'z-new',
        idpOrgId: STAFF_IDP,
        email: 'inv@techrida.test',
        displayName: 'In Vited',
        status: 'invited',
      });
      await mirror.bootstrap(tx, store.orgs[0]!, scope, id);
      return id;
    });
    const resolved = await mirror.resolve({
      zitadelUserId: 'z-new',
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
    });
    expect(resolved).toEqual({
      userId,
      status: 'active',
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
      memberships: [
        { organizationId: STAFF_ORG, isDefault: true, roleKeys: null, departmentId: null },
      ],
    });
    expect(store.users.find((u) => u.id === userId)?.status).toBe('active');
    expect(queue.added).toEqual([{ name: 'users.sync', data: { zitadelUserId: 'z-new' } }]);
  });
});

describe('A ZITADEL read never opens an invited row of a person with no way to sign in', () => {
  // ZITADEL v4.20.8 reports a user made by v2 CreateUser as USER_STATE_ACTIVE before they accept the invite.
  beforeEach(async () => {
    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
    store.users[0]!.status = 'invited';
  });

  it('keeps the row invited on a sync', async () => {
    await mirror.syncUser('z1');

    expect(store.users[0]?.status).toBe('invited');
  });

  it('keeps the row invited on a reconcile pass', async () => {
    await mirror.reconcile();

    expect(store.users[0]?.status).toBe('invited');
  });

  it('keeps a flagged invited row invited when an admin resolves it', async () => {
    const row = { ...store.users[0]!, identityReviewRequired: true };

    const plan = await mirror.prepareResolve(store.orgs[0]!, row);

    expect(plan.next.status).toBe('invited');
  });

  it('still closes an invited row ZITADEL deactivated', async () => {
    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));

    await mirror.syncUser('z1');

    expect(store.users[0]?.status).toBe('inactive');
  });
});

describe('Service users and the first-instance admin are kept out of the staff directory (PROD-U29)', () => {
  const rowOf = (z: string) => store.users.find((u) => u.zitadelUserId === z);

  it('writes the row of a service (machine) user a webhook names hidden', async () => {
    zitadel.users.set(
      'm1',
      zUser('m1', { email: null, displayName: 'bos-provisioner', machine: true }),
    );

    await mirror.syncUser('m1');

    expect(rowOf('m1')?.hiddenReason).toBe('service_account');
  });

  it('hides the row an older sync made for a service user, and keeps it', async () => {
    zitadel.users.set('m1', zUser('m1', { email: null, displayName: 'IAM_LOGIN_CLIENT' }));
    await mirror.syncUser('m1');
    zitadel.users.set(
      'm1',
      zUser('m1', { email: null, displayName: 'IAM_LOGIN_CLIENT', machine: true }),
    );

    expect(await mirror.syncUser('m1')).toBe(true);

    expect(rowOf('m1')).toMatchObject({ hiddenReason: 'service_account', status: 'active' });
  });

  it('writes a listed service user hidden on a reconcile pass, with its roles: it may still approve', async () => {
    // The QA seed's bos-loadtest-approver: a service user holding the accountant role, the second approver a manual
    // invoice needs. No webhook names it, so only the pass makes its row.
    zitadel.users.set(
      'm1',
      zUser('m1', { email: null, displayName: 'bos-loadtest-approver', machine: true }),
    );
    zitadel.grants.set('m1', ['accountant']);

    await mirror.reconcile({ yieldMs: 0 });

    expect(rowOf('m1')).toMatchObject({ hiddenReason: 'service_account', status: 'active' });
    expect(store.roles.get(rowOf('m1')!.id)).toEqual(['accountant']);
  });

  it("hides a service user's row a reconcile pass no longer lists", async () => {
    zitadel.users.set('m1', zUser('m1', { email: null, displayName: 'bos-provisioner' }));
    await mirror.syncUser('m1');
    zitadel.users.set(
      'm1',
      zUser('m1', { email: null, displayName: 'bos-provisioner', machine: true }),
    );
    zitadel.hiddenFromList.add('m1');
    zitadel.users.set('p1', zUser('p1'));

    const result = await mirror.reconcile();

    expect(rowOf('m1')).toMatchObject({ hiddenReason: 'service_account', status: 'active' });
    expect(rowOf('p1')?.hiddenReason ?? null).toBeNull();
    expect(result.changed).toBeGreaterThanOrEqual(2);
  });

  it("keeps mirroring a hidden service user's state and roles on later passes, with no webhook", async () => {
    zitadel.users.set(
      'm1',
      zUser('m1', { email: null, displayName: 'bos-provisioner', machine: true }),
    );
    zitadel.grants.set('m1', ['finance']);
    await mirror.syncUser('m1');
    zitadel.hiddenFromList.add('m1');
    zitadel.users.set('p1', zUser('p1'));
    await mirror.reconcile();
    const id = rowOf('m1')!.id;
    expect(store.roles.get(id)).toEqual(['finance']);

    zitadel.grants.set('m1', []);
    zitadel.users.set(
      'm1',
      zUser('m1', {
        email: null,
        displayName: 'bos-provisioner',
        machine: true,
        status: 'inactive',
      }),
    );
    await mirror.reconcile();

    expect(rowOf('m1')).toMatchObject({ hiddenReason: 'service_account', status: 'inactive' });
    expect(store.roles.get(id) ?? []).toEqual([]);
  });

  it('shows again a person migration 0235 took for a service user, once ZITADEL lists them as a person', async () => {
    zitadel.users.set('h1', zUser('h1', { email: null, displayName: 'Quiet Person' }));
    await mirror.syncUser('h1');
    rowOf('h1')!.hiddenReason = 'service_account';
    zitadel.users.set(
      'h1',
      zUser('h1', { email: 'quiet@example.test', displayName: 'Quiet Person' }),
    );

    await mirror.reconcile();

    expect(rowOf('h1')?.hiddenReason ?? null).toBeNull();
  });

  it('hides the first-instance admin bootstrap recorded on the staff org, when the row is made and after', async () => {
    store.orgs[0]!.firstInstanceAdminId = 'admin0';
    zitadel.users.set('admin0', zUser('admin0', { displayName: 'ZITADEL Admin' }));
    zitadel.users.set('p1', zUser('p1'));

    await mirror.syncUser('admin0');
    await mirror.syncUser('p1');

    expect(rowOf('admin0')?.hiddenReason).toBe('first_instance_admin');
    expect(rowOf('p1')?.hiddenReason ?? null).toBeNull();
    // Retired by finalize: still hidden.
    zitadel.users.set(
      'admin0',
      zUser('admin0', { displayName: 'ZITADEL Admin', status: 'inactive' }),
    );
    await mirror.syncUser('admin0');
    expect(rowOf('admin0')).toMatchObject({
      hiddenReason: 'first_instance_admin',
      status: 'inactive',
    });
  });

  it('hides an existing row of the first-instance admin once bootstrap records the id', async () => {
    zitadel.users.set('admin0', zUser('admin0', { displayName: 'ZITADEL Admin' }));
    await mirror.syncUser('admin0');
    store.orgs[0]!.firstInstanceAdminId = 'admin0';

    await mirror.reconcile();

    expect(rowOf('admin0')?.hiddenReason).toBe('first_instance_admin');
  });
});

describe('An invited person who set up a way to sign in is no longer invited', () => {
  // PROD-U29: Hal Fway (portal) and joshna (staff) enrolled a password and TOTP but had not signed in yet, and stayed
  // invited for hours: an admin could neither deactivate them nor cancel the (accepted) invitation.
  beforeEach(async () => {
    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
    store.users[0]!.status = 'invited';
    zitadel.enrolled.add('z1');
  });

  it('opens the row on a sync', async () => {
    expect(await mirror.syncUser('z1')).toBe(true);

    expect(statusOf('z1')).toBe('active');
  });

  it('opens the row on a reconcile pass', async () => {
    await mirror.reconcile();

    expect(statusOf('z1')).toBe('active');
  });

  it.each([
    [
      'flagged for an identity review',
      (): void => {
        store.users[0]!.identityReviewRequired = true;
      },
    ],
    [
      'whose invite has not committed',
      (): void => {
        store.cursors.set('users.invite-pending:z1', 'pending');
      },
    ],
  ] as const)(
    'keeps the row of an enrolled person %s invited, on a sync and a pass',
    async (_label, close) => {
      close();

      await mirror.syncUser('z1');
      expect(statusOf('z1')).toBe('invited');
      await mirror.reconcile({ yieldMs: 0 });
      expect(statusOf('z1')).toBe('invited');
    },
  );

  it('keeps the row invited when ZITADEL cannot say whether they have a sign-in method', async () => {
    zitadel.hasSignInMethod = () => Promise.reject(new Error('ZITADEL 503'));

    await mirror.syncUser('z1');

    expect(statusOf('z1')).toBe('invited');
  });

  it('opens an invited portal row on a reconcile pass, though the pass walks staff orgs only', async () => {
    zitadel.users.set('p1', zUser('p1', { orgId: CUST_ZORG }));
    await mirror.syncUser('p1');
    store.users.find((u) => u.zitadelUserId === 'p1')!.status = 'invited';
    zitadel.enrolled.add('p1');

    await mirror.reconcile();

    expect(statusOf('p1')).toBe('active');
  });

  it('reaches every invited portal row over passes, when more are waiting than one pass checks', async () => {
    // One pass checks at most 500: the 501st, who did enrol, must not wait behind 500 who never do.
    const ids = Array.from({ length: 501 }, (_, i) => `p${String(i).padStart(3, '0')}`);
    for (const id of ids) {
      zitadel.users.set(id, zUser(id, { orgId: CUST_ZORG }));
      await mirror.syncUser(id);
      store.users.find((u) => u.zitadelUserId === id)!.status = 'invited';
    }
    const last = ids.at(-1)!;
    zitadel.enrolled.add(last);

    await mirror.reconcile();
    await mirror.reconcile();

    expect(statusOf(ids[0]!)).toBe('invited');
    expect(statusOf(last)).toBe('active');
  }, 60_000);

  it('leaves an invited person with no sign-in method invited on a reconcile pass', async () => {
    zitadel.users.set('p2', zUser('p2', { orgId: CUST_ZORG }));
    await mirror.syncUser('p2');
    store.users.find((u) => u.zitadelUserId === 'p2')!.status = 'invited';

    await mirror.reconcile();

    expect(statusOf('p2')).toBe('invited');
  });
});

describe('UserMirror.reopenUnacceptedInvites: rows a sync opened before the invite was accepted', () => {
  const seed = async (id: string, over: Partial<ReturnType<typeof zUser>> = {}) => {
    zitadel.users.set(id, zUser(id, over));
    await mirror.syncUser(id);
  };
  const statusOf = (id: string) => store.users.find((u) => u.zitadelUserId === id)?.status;

  it('turns an active row back to invited when the person never signed in and ZITADEL has no sign-in method for them', async () => {
    await seed('z-flipped');

    const result = await mirror.reopenUnacceptedInvites();

    expect(statusOf('z-flipped')).toBe('invited');
    expect(result).toMatchObject({ checked: 1, reopened: 1, complete: true });
  });

  it('audits each row it reopens and logs one summary line with the skip reasons', async () => {
    const record = vi.spyOn(AuditService.prototype, 'record').mockResolvedValue(undefined);
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await seed('z-flipped');
    await seed('z-enrolled');
    zitadel.enrolled.add('z-enrolled');
    const flippedId = store.users.find((u) => u.zitadelUserId === 'z-flipped')!.id;

    await mirror.reopenUnacceptedInvitesOnce();

    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'users.invite_reopened',
        entityType: 'users',
        entityId: flippedId,
      }),
    );
    expect(log).toHaveBeenCalledWith(
      'users.reopen-invites checked=2 reopened=1 skipped=has_sign_in_method:1 complete=true',
    );
  });

  it('never reopens someone who can sign in only through an external identity provider', async () => {
    // ListAuthenticationMethodTypes lists IDP for an IdP link: hasSignInMethod is true (zitadel-admin.client.test).
    await seed('z-idp-only');
    zitadel.enrolled.add('z-idp-only');

    await mirror.reopenUnacceptedInvites();

    expect(statusOf('z-idp-only')).toBe('active');
  });

  it('never reopens a Founder (the first admin bootstrap or the seed made)', async () => {
    await seed('z-founder');
    const founderId = store.users.find((u) => u.zitadelUserId === 'z-founder')!.id;
    store.roles.set(founderId, ['founder']);

    const result = await mirror.reopenUnacceptedInvites();

    expect(statusOf('z-founder')).toBe('active');
    expect(result.checked).toBe(0);
  });

  it.each([
    ['made Founder', (id: string) => store.roles.set(id, ['founder'])],
    ['signed in', (id: string) => store.signedIn.add(id)],
  ] as const)(
    'leaves alone a person %s after the candidates were listed',
    async (_label, change) => {
      await seed('z-changing');
      const id = store.users.find((u) => u.zitadelUserId === 'z-changing')!.id;
      const real = zitadel.hasSignInMethod.bind(zitadel);
      vi.spyOn(zitadel, 'hasSignInMethod').mockImplementationOnce(async (zid: string) => {
        change(id);
        return real(zid);
      });

      const result = await mirror.reopenUnacceptedInvites();

      expect(statusOf('z-changing')).toBe('active');
      expect(result).toMatchObject({ reopened: 0, skipped: { changed_meanwhile: 1 } });
    },
  );

  it('leaves alone a person who signed in, has a sign-in method, is a service user, flagged, locked or inactive in ZITADEL', async () => {
    await seed('z-signed-in');
    store.signedIn.add(store.users.find((u) => u.zitadelUserId === 'z-signed-in')!.id);
    await seed('z-enrolled');
    zitadel.enrolled.add('z-enrolled');
    await seed('z-machine', { machine: true });
    await seed('z-flagged');
    store.users.find((u) => u.zitadelUserId === 'z-flagged')!.identityReviewRequired = true;
    await seed('z-locked');
    store.users.find((u) => u.zitadelUserId === 'z-locked')!.lockReason = 'admin';
    await seed('z-closed');
    zitadel.users.set('z-closed', zUser('z-closed', { status: 'inactive' }));

    const result = await mirror.reopenUnacceptedInvites();

    for (const id of ['z-signed-in', 'z-enrolled', 'z-machine', 'z-locked']) {
      expect(statusOf(id)).toBe('active');
    }
    expect(statusOf('z-flagged')).not.toBe('invited');
    expect(statusOf('z-closed')).toBe('active');
    expect(result).toMatchObject({ reopened: 0, complete: true });
  });

  it('is not complete when ZITADEL cannot answer for someone, and still repairs the others', async () => {
    await seed('z-flipped');
    await seed('z-unreadable');
    const real = zitadel.hasSignInMethod.bind(zitadel);
    vi.spyOn(zitadel, 'hasSignInMethod').mockImplementation((id: string) =>
      id === 'z-unreadable' ? Promise.reject(new Error('ZITADEL 503')) : real(id),
    );
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const result = await mirror.reopenUnacceptedInvites();

    expect(statusOf('z-flipped')).toBe('invited');
    expect(statusOf('z-unreadable')).toBe('active');
    expect(result).toMatchObject({ checked: 2, reopened: 1, complete: false });
  });

  it("runs once per tenant: one tenant's empty pass does not mark another tenant done", async () => {
    const other = '00000000-0000-4000-8000-0000000000e2';
    const list = vi.spyOn(store, 'listReopenCandidates').mockResolvedValue([]);

    await runWithTenantScope(other, () => mirror.reopenUnacceptedInvitesOnce());
    await runWithTenantScope(TENANT, () => mirror.reopenUnacceptedInvitesOnce());

    expect(list).toHaveBeenCalledTimes(2);
  });

  it('a global marker written before the per-tenant runs still stops every tenant', async () => {
    for (const marker of ['done', 'gave-up']) {
      store.cursors.set(REOPEN_INVITES_DONE, marker);
      const list = vi.spyOn(store, 'listReopenCandidates');

      await runWithTenantScope(TENANT, () => mirror.reopenUnacceptedInvitesOnce());

      expect(list).not.toHaveBeenCalled();
      list.mockRestore();
    }
  });

  it('runs once: marked done after a complete run, never after an incomplete one', async () => {
    await seed('z-flipped');
    vi.spyOn(zitadel, 'hasSignInMethod').mockRejectedValueOnce(new Error('ZITADEL 503'));
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await mirror.reopenUnacceptedInvitesOnce();
    expect(statusOf('z-flipped')).toBe('active');
    expect(store.cursors.get(REOPEN_INVITES_DONE)).not.toBe('done');

    await mirror.reopenUnacceptedInvitesOnce();
    expect(statusOf('z-flipped')).toBe('invited');
    expect(store.cursors.get(REOPEN_INVITES_DONE)).toBe('done');

    const list = vi.spyOn(store, 'listReopenCandidates');
    await mirror.reopenUnacceptedInvitesOnce();
    expect(list).not.toHaveBeenCalled();
  });

  it('gives up after 6 incomplete passes: marks gave-up, warns once with the failures per person, then checks nothing', async () => {
    await seed('z-flipped');
    await seed('z-stuck');
    await seed('z-flaky');
    let flakyCalls = 0;
    const real = zitadel.hasSignInMethod.bind(zitadel);
    vi.spyOn(zitadel, 'hasSignInMethod').mockImplementation((id: string) => {
      if (id === 'z-stuck') return Promise.reject(new Error('ZITADEL 503'));
      if (id === 'z-flaky' && (flakyCalls += 1) <= 2)
        return Promise.reject(new Error('ZITADEL 503'));
      return real(id);
    });
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    for (let pass = 1; pass <= 5; pass += 1) {
      await mirror.reopenUnacceptedInvitesOnce();
      expect(store.cursors.get(REOPEN_INVITES_DONE)).not.toBe('gave-up');
    }
    await mirror.reopenUnacceptedInvitesOnce();

    expect(store.cursors.get(REOPEN_INVITES_DONE)).toBe('gave-up');
    const gaveUp = warn.mock.calls
      .map(([line]) => String(line))
      .filter((l) => l.includes('gave up'));
    expect(gaveUp).toEqual([
      'users.reopen-invites gave up after 6 incomplete passes; failures=z-flaky:2,z-stuck:6',
    ]);
    expect(statusOf('z-flipped')).toBe('invited');
    expect(statusOf('z-flaky')).toBe('invited');
    expect(statusOf('z-stuck')).toBe('active');

    const list = vi.spyOn(store, 'listReopenCandidates');
    await mirror.reopenUnacceptedInvitesOnce();
    expect(list).not.toHaveBeenCalled();
  });

  it('starts afresh from a marker with impossible progress (negative or fractional passes, non-integer counts)', async () => {
    await seed('z-stuck');
    vi.spyOn(zitadel, 'hasSignInMethod').mockRejectedValue(new Error('ZITADEL 503'));
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    for (const marker of [
      '{"passes":-100,"failures":{}}',
      '{"passes":2.5,"failures":{}}',
      '{"passes":1,"failures":{"z-stuck":"2"}}',
    ]) {
      store.cursors.set(REOPEN_INVITES_DONE, marker);
      await mirror.reopenUnacceptedInvitesOnce();
      expect(JSON.parse(store.cursors.get(REOPEN_INVITES_DONE)!)).toEqual({
        passes: 1,
        failures: { 'z-stuck': 1 },
      });
    }
  });

  it('runs again once an admin clears the gave-up marker', async () => {
    await seed('z-flipped');
    store.cursors.set(REOPEN_INVITES_DONE, 'gave-up');

    await mirror.reopenUnacceptedInvitesOnce();
    expect(statusOf('z-flipped')).toBe('active');

    store.cursors.delete(REOPEN_INVITES_DONE);
    await mirror.reopenUnacceptedInvitesOnce();
    expect(statusOf('z-flipped')).toBe('invited');
    expect(store.cursors.get(REOPEN_INVITES_DONE)).toBe('done');
  });

  it('changes nothing on a second run', async () => {
    await seed('z-flipped');
    await mirror.reopenUnacceptedInvites();

    expect(await mirror.reopenUnacceptedInvites()).toMatchObject({
      checked: 0,
      reopened: 0,
      complete: true,
    });
  });
});

describe('UserMirror status changes are re-read behind the row lock (F1-Q5)', () => {
  /** getUser answers `stale` once (the read before the row lock), then whatever ZITADEL now holds. */
  const staleOnce = (stale: ReturnType<typeof zUser>) => {
    const real = zitadel.getUser.bind(zitadel);
    let served = false;
    vi.spyOn(zitadel, 'getUser').mockImplementation((id: string) => {
      if (served) return real(id);
      served = true;
      return Promise.resolve(stale);
    });
  };

  beforeEach(async () => {
    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
  });

  it('does not write back an active state read before an admin deactivated the user (old code: active again)', async () => {
    // The admin's action: ZITADEL and the mirror both say inactive now.
    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));
    store.users[0]!.status = 'inactive';
    staleOnce(zUser('z1'));

    await mirror.syncUser('z1');

    expect(store.users[0]?.status).toBe('inactive');
  });

  it('does not write back an inactive state read before an admin reactivated the user', async () => {
    store.users[0]!.status = 'active';
    staleOnce(zUser('z1', { status: 'inactive' }));

    await mirror.syncUser('z1');

    expect(store.users[0]?.status).toBe('active');
  });

  it('leaves a change that would let someone in for the next pass when the re-read fails', async () => {
    store.users[0]!.status = 'inactive';
    let calls = 0;
    vi.spyOn(zitadel, 'getUser').mockImplementation(() => {
      calls += 1;
      return calls === 1 ? Promise.resolve(zUser('z1')) : Promise.reject(new Error('ZITADEL 503'));
    });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await mirror.syncUser('z1');

    expect(store.users[0]?.status).toBe('inactive');
  });

  it('still applies a change that takes access away when the re-read fails', async () => {
    let calls = 0;
    vi.spyOn(zitadel, 'getUser').mockImplementation(() => {
      calls += 1;
      return calls === 1
        ? Promise.resolve(zUser('z1', { status: 'inactive' }))
        : Promise.reject(new Error('ZITADEL 503'));
    });

    await mirror.syncUser('z1');

    expect(store.users[0]?.status).toBe('inactive');
  });
});

describe('UserMirror mirrors ZITADEL locks as a timed lock (F1-Q4)', () => {
  // A lock ZITADEL set a minute ago, after the lockout policy was pinned an hour ago: a failed-sign-in lock.
  const locked = (over: Partial<ReturnType<typeof zUser>> = {}) =>
    zUser('z1', {
      status: 'inactive',
      locked: true,
      changedAt: new Date(Date.now() - 60_000),
      ...over,
    });

  beforeEach(async () => {
    store.cursors.set(
      lockoutPinnedCursor(STAFF_ZORG),
      new Date(Date.now() - 3_600_000).toISOString(),
    );
    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
  });

  it('turns a lock ZITADEL set after failed sign-ins into a lock that ends 15 minutes after ZITADEL locked them', async () => {
    const lockedAt = new Date(Date.now() - 4 * 60_000);
    zitadel.users.set('z1', locked({ changedAt: lockedAt }));

    expect(await mirror.syncUser('z1')).toBe(true);

    expect(store.users[0]).toMatchObject({
      status: 'inactive',
      lockReason: 'failed_sign_ins',
      lockedUntil: new Date(
        lockedAt.getTime() + ACCOUNT_LOCKOUT.lockMinutes * 60_000,
      ).toISOString(),
    });
  });

  it('treats a lock without a change date as an admin lock, which never ends by itself (P2-1)', async () => {
    zitadel.users.set('z1', locked({ changedAt: null }));

    await mirror.syncUser('z1');

    expect(store.users[0]).toMatchObject({ lockReason: 'admin', lockedUntil: null });
  });

  it('treats a lock from before the lockout policy was pinned as an admin lock (console lock, P2-1)', async () => {
    zitadel.users.set('z1', locked({ changedAt: new Date(Date.now() - 2 * 3_600_000) }));

    await mirror.syncUser('z1');

    expect(store.users[0]).toMatchObject({ lockReason: 'admin', lockedUntil: null });
  });

  it('treats a lock older than one window as an admin lock even after the pin (P2-1)', async () => {
    zitadel.users.set(
      'z1',
      locked({ changedAt: new Date(Date.now() - (ACCOUNT_LOCKOUT.lockMinutes + 1) * 60_000) }),
    );

    await mirror.syncUser('z1');

    expect(store.users[0]).toMatchObject({ lockReason: 'admin', lockedUntil: null });
  });

  it('treats every lock as an admin lock while the lockout policy was never pinned (P2-1)', async () => {
    store.cursors.delete(lockoutPinnedCursor(STAFF_ZORG));
    zitadel.users.set('z1', locked());

    await mirror.syncUser('z1');

    expect(store.users[0]).toMatchObject({ lockReason: 'admin', lockedUntil: null });
  });

  it('keeps a console-locked user locked through reconcile and the lock-expiry job (P2-1)', async () => {
    // Locked in the console two hours ago, before this deployment pinned the policy.
    zitadel.users.set('z1', locked({ changedAt: new Date(Date.now() - 2 * 3_600_000) }));
    const unlockUser = vi.fn(() => Promise.resolve());
    const client = Object.assign(zitadel, { unlockUser }).asClient();
    const audit = { record: vi.fn(() => Promise.resolve()) } as unknown as AuditService;
    const expiry = new UserLocks(db, store, client, audit, new FakeSignOutMarks());

    await mirror.reconcile();
    const result = await expiry.expire(new Date(Date.now() + 2 * 3_600_000));

    expect(result).toEqual({ unlocked: 0, cleared: 0, postponed: 0 });
    expect(unlockUser).not.toHaveBeenCalled();
    expect(store.users[0]).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
      lockedUntil: null,
    });
  });

  it('keeps an admin lock as it is while ZITADEL still holds the user locked', async () => {
    zitadel.users.set('z1', locked());
    Object.assign(store.users[0]!, { status: 'inactive', lockReason: 'admin', lockedUntil: null });
    const writes = store.updates.length;

    expect(await mirror.syncUser('z1')).toBe(false);

    expect(store.updates.length).toBe(writes);
    expect(store.users[0]).toMatchObject({ lockReason: 'admin', lockedUntil: null });
  });

  it('clears the lock when ZITADEL lets the user in again (unlocked in the console)', async () => {
    zitadel.users.set('z1', locked());
    await mirror.syncUser('z1');
    zitadel.users.set('z1', zUser('z1'));

    await mirror.syncUser('z1');

    expect(store.users[0]).toMatchObject({ status: 'active', lockReason: null, lockedUntil: null });
  });

  it('clears the lock but keeps the person out when ZITADEL deactivates a locked user', async () => {
    zitadel.users.set('z1', locked());
    await mirror.syncUser('z1');
    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));

    expect(await mirror.syncUser('z1')).toBe(true);

    expect(store.users[0]).toMatchObject({ status: 'inactive', lockReason: null });
  });

  it('does not write a lock read before an admin unlocked the user', async () => {
    // The admin's unlock: ZITADEL and the mirror both say active now; the sync read the user while still locked.
    let calls = 0;
    vi.spyOn(zitadel, 'getUser').mockImplementation(() => {
      calls += 1;
      return Promise.resolve(calls === 1 ? locked() : zUser('z1'));
    });

    await mirror.syncUser('z1');

    expect(store.users[0]?.status).toBe('active');
    expect(store.users[0]?.lockReason ?? null).toBeNull();
  });

  it('keeps the stored lock when the re-read of a lock-only change fails', async () => {
    zitadel.users.set('z1', locked());
    await mirror.syncUser('z1');
    const until = store.users[0]?.lockedUntil;
    let calls = 0;
    vi.spyOn(zitadel, 'getUser').mockImplementation(() => {
      calls += 1;
      return calls === 1
        ? Promise.resolve(zUser('z1', { status: 'inactive' }))
        : Promise.reject(new Error('ZITADEL 503'));
    });

    await mirror.syncUser('z1');

    expect(store.users[0]).toMatchObject({
      status: 'inactive',
      lockReason: 'failed_sign_ins',
      lockedUntil: until,
    });
  });
});

describe('UserMirror reads ZITADEL with no transaction open and writes only a row nobody changed meanwhile', () => {
  const adminLock = () => ({ reason: 'admin' as const, lockedAt: new Date(), until: null });

  beforeEach(async () => {
    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
    // Reactivated in the console: ZITADEL says active, the row says inactive.
    store.users[0]!.status = 'inactive';
  });

  it('re-reads a status change outside any transaction', async () => {
    const openAt: number[] = [];
    const real = zitadel.getUser.bind(zitadel);
    vi.spyOn(zitadel, 'getUser').mockImplementation((id: string) => {
      openAt.push(db.open);
      return real(id);
    });

    expect(await mirror.syncUser('z1')).toBe(true);

    expect(openAt).toEqual([0, 0]);
    expect(store.users[0]?.status).toBe('active');
  });

  it('does not write a console reactivation over an admin lock that committed during the re-read (old code: active, lock gone)', async () => {
    const real = zitadel.getUser.bind(zitadel);
    let calls = 0;
    vi.spyOn(zitadel, 'getUser').mockImplementation(async (id: string) => {
      calls += 1;
      if (calls !== 2) return real(id);
      // ZITADEL answered "active", then the admin's lock landed: the row first, ZITADEL just before commit.
      const answer = { ...(await real(id))! };
      const row = store.users[0]!;
      await store.updateUser(tx, row.id, {
        email: row.email,
        displayName: row.displayName,
        status: 'inactive',
        lock: adminLock(),
      });
      zitadel.users.set('z1', zUser('z1', { status: 'inactive', locked: true }));
      return answer;
    });

    await mirror.syncUser('z1');

    expect(store.users[0]).toMatchObject({ status: 'inactive', lockReason: 'admin' });
    expect(calls).toBe(3);
  });

  it('gives up after three changed reads with UserSyncContendedError, so the sync job is retried (old code: false, as for no change)', async () => {
    const real = zitadel.getUser.bind(zitadel);
    let calls = 0;
    vi.spyOn(zitadel, 'getUser').mockImplementation(async (id: string) => {
      calls += 1;
      const answer = await real(id);
      if (calls > 1) {
        const row = store.users[0]!;
        await store.updateUser(tx, row.id, {
          email: row.email,
          displayName: `Renamed ${calls}`,
          status: row.status,
        });
      }
      return answer;
    });

    const error = await mirror.syncUser('z1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UserSyncContendedError);
    expect(error).toMatchObject({ zitadelUserId: 'z1' });
    expect(calls).toBe(4);
    expect(store.users[0]).toMatchObject({ status: 'inactive', displayName: 'Renamed 4' });
  });

  it('a reconcile pass logs a contended user and goes on: the others are synced and a missing one is still deactivated', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    zitadel.users.set('gone', zUser('gone'));
    await mirror.syncUser('gone');
    zitadel.users.set('gone', zUser('gone', { status: 'inactive' }));
    zitadel.hiddenFromList.add('gone');
    zitadel.users.set('z1', zUser('z1', { displayName: 'Renamed in ZITADEL' }));
    zitadel.users.set('new', zUser('new'));
    // Every locked read of z1 finds a version other than the one read before it: someone writes it each time.
    const realFind = store.findByZitadelId.bind(store);
    vi.spyOn(store, 'findByZitadelId').mockImplementation(
      async (q: Parameters<typeof realFind>[0], z: string, lock?: boolean) => {
        const row = store.users.find((u) => u.zitadelUserId === z);
        if (lock === true && z === 'z1' && row) {
          await store.updateUser(tx, row.id, {
            email: row.email,
            displayName: row.displayName,
            status: row.status,
          });
        }
        return realFind(q, z);
      },
    );

    const result = await mirror.reconcile();

    const byZ = (z: string) => store.users.find((u) => u.zitadelUserId === z);
    expect(byZ('z1')?.displayName).not.toBe('Renamed in ZITADEL');
    expect(byZ('z1')?.status).toBe('inactive');
    expect(byZ('new')?.status).toBe('active');
    expect(byZ('gone')?.status).toBe('inactive');
    expect(result).toEqual({ scanned: 2, changed: 2 }); // new inserted, gone deactivated
    expect(store.cursors.get(`users.reconcile:${STAFF_ZORG}`)).toBe('0');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('z1 kept changing'));
  });
});

describe('R6C1: identity lease follow-ups', () => {
  afterEach(() => {
    resetFounderLeaseShutdown();
    vi.restoreAllMocks();
  });

  const busy = (code: '55P03' | '40P01') => Object.assign(new Error('busy'), { code });

  it('(a, f) trusts ZITADEL as untouched only after a TTL takeover, and audits the decision', async () => {
    const record = vi.spyOn(AuditService.prototype, 'record').mockResolvedValue(undefined);
    zitadel.users.set('z1', zUser('z1'));
    zitadel.users.set('z2', zUser('z2'));
    await mirror.syncUser('z1');
    await mirror.syncUser('z2');
    const idOf = (z: string) => store.users.find((u) => u.zitadelUserId === z)!;
    const actions = () => record.mock.calls.map((c) => (c[1] as { action: string }).action);

    // z1: the previous holder released the lease with its removal still recorded: not a takeover.
    store.founderRemovals.set(TENANT, {
      userId: idOf('z1').id,
      zitadelUserId: 'z1',
      intent: 'deactivate',
    });
    await mirror.syncUser('z1');
    expect(idOf('z1').identityReviewRequired).toBe(true);
    expect(actions()).not.toContain('identity.removal_untouched');

    // z2: the previous holder died with the lease past its TTL: ZITADEL still shows them active, so nothing is flagged.
    store.founderRemovals.set(TENANT, {
      userId: idOf('z2').id,
      zitadelUserId: 'z2',
      intent: 'deactivate',
    });
    store.founderLeases.set(TENANT, 'dead-holder');
    store.expiredLeases.add(TENANT);
    await mirror.syncUser('z2');
    expect(idOf('z2').identityReviewRequired).not.toBe(true);
    expect(actions()).toContain('identity.removal_untouched');
    expect(store.claims.at(-1)).toMatchObject({ ttlTakeover: true });
  });

  it('(b) shutdown frees the leases this process holds and refuses new ones', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const running = withFounderRemovalLease(store, TENANT, async () => {
      entered();
      await gate;
      return 'finished';
    });
    await inside;
    expect(store.founderLeases.has(TENANT)).toBe(true);

    await mirror.onApplicationShutdown();

    expect(store.founderLeases.has(TENANT)).toBe(false);
    await expect(
      withFounderRemovalLease(store, TENANT, () => Promise.resolve(1)),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    release();
    expect(await running).toBe('finished');
  });

  it('(b) a reconcile pass that meets a shutdown takes no further lease turns', async () => {
    for (const id of ['a', 'b']) zitadel.users.set(id, zUser(id));
    await mirror.onApplicationShutdown();
    expect(await mirror.reconcile({ yieldMs: 0 })).toEqual({ scanned: 2, changed: 0 });
    expect(store.users).toEqual([]);
    expect(store.claims).toEqual([]);
  });

  it('(c) reconcile gives a waiting identity change the lease between users', async () => {
    for (const id of ['a', 'b', 'c']) zitadel.users.set(id, zUser(id));
    const pass = async (yieldMs: number) => {
      let won = 0;
      let stop = false;
      const waiter = (async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        while (!stop) {
          if (await store.claimFounderLease(TENANT, 'waiter', 300, 100)) {
            won += 1;
            await store.releaseFounderLease(TENANT, 'waiter');
          }
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      })();
      await mirror.reconcile({ yieldMs, yieldAfterMs: 0 });
      stop = true;
      await waiter;
      return won;
    };
    // No pause: the pass never leaves the lease free long enough for a waiter to be scheduled.
    expect(await pass(0)).toBe(0);
    expect(await pass(30)).toBeGreaterThan(0);
  });

  it('(c2) the invited portal rows a pass syncs also give a waiting identity change the lease between them', async () => {
    for (const id of ['p1', 'p2', 'p3']) {
      zitadel.users.set(id, zUser(id, { orgId: CUST_ZORG }));
      await mirror.syncUser(id);
      store.users.find((u) => u.zitadelUserId === id)!.status = 'invited';
    }
    let won = 0;
    let stop = false;
    const waiter = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      while (!stop) {
        if (await store.claimFounderLease(TENANT, 'waiter', 300, 100)) {
          won += 1;
          await store.releaseFounderLease(TENANT, 'waiter');
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    })();
    await mirror.reconcile({ yieldMs: 30, yieldAfterMs: 0 });
    stop = true;
    await waiter;

    expect(won).toBeGreaterThan(0);
  });

  it('(c3) the invited portal rows of a tenant whose lease is held are left for the next pass after one try', async () => {
    for (const id of ['p1', 'p2', 'p3']) {
      zitadel.users.set(id, zUser(id, { orgId: CUST_ZORG }));
      await mirror.syncUser(id);
      store.users.find((u) => u.zitadelUserId === id)!.status = 'invited';
    }
    expect(await store.claimFounderLease(TENANT, 'admin-action', 300, 100)).toBe(true);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await mirror.reconcile({ yieldMs: 0 });

    const invited = warn.mock.calls.filter(([m]) => String(m).includes('users.reconcile: invited'));
    expect(invited).toHaveLength(1);
  });

  it('(d) a busy access lock leaves that user for the next pass, and fails a sync job as contention', async () => {
    zitadel.users.set('z1', zUser('z1'));
    zitadel.users.set('z2', zUser('z2'));
    vi.spyOn(store, 'insertUser').mockRejectedValueOnce(busy('55P03'));
    const result = await mirror.reconcile({ yieldMs: 0 });
    expect(result.scanned).toBe(2);
    expect(store.users.map((u) => u.zitadelUserId)).toEqual(['z2']);

    zitadel.users.set('z3', zUser('z3'));
    vi.spyOn(store, 'insertUser').mockRejectedValueOnce(busy('40P01'));
    await expect(mirror.syncUser('z3')).rejects.toBeInstanceOf(UserSyncContendedError);
  });

  it('(e) deactivateMissing asks ZITADEL about a missing person under the tenant lease', async () => {
    zitadel.users.set('keep', zUser('keep'));
    zitadel.users.set('gone', zUser('gone'));
    await mirror.syncUser('keep');
    await mirror.syncUser('gone');
    zitadel.users.set('gone', zUser('gone', { status: 'inactive' }));
    zitadel.hiddenFromList.add('gone');
    const real = zitadel.getUser.bind(zitadel);
    const held: boolean[] = [];
    vi.spyOn(zitadel, 'getUser').mockImplementation((id: string) => {
      if (id === 'gone') held.push(store.founderLeases.has(TENANT));
      return real(id);
    });

    await mirror.reconcile({ yieldMs: 0 });

    expect(held.length).toBeGreaterThan(0);
    expect(held.every(Boolean)).toBe(true);
    expect(store.users.find((u) => u.zitadelUserId === 'gone')?.status).toBe('inactive');
  });

  it('(g) the invited-to-active flip of resolve runs under the tenant lease, and is a 503 while another change holds it', async () => {
    const userId = await withTx(db, scope, systemActor('test'), async (t) => {
      const id = await store.insertUser(t, scope, {
        zitadelUserId: 'z-new',
        idpOrgId: STAFF_IDP,
        email: 'inv@techrida.test',
        displayName: 'In Vited',
        status: 'invited',
      });
      await mirror.bootstrap(t, store.orgs[0]!, scope, id);
      return id;
    });
    const input = { zitadelUserId: 'z-new', tenantId: TENANT, idpOrgId: STAFF_IDP };

    store.founderLeases.set(TENANT, 'other-change');
    await expect(mirror.resolve(input)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(store.users.find((u) => u.id === userId)?.status).toBe('invited');
    expect(queue.added).toEqual([]);
    store.founderLeases.delete(TENANT);

    const real = store.updateUser.bind(store);
    const held: boolean[] = [];
    vi.spyOn(store, 'updateUser').mockImplementation((...args) => {
      held.push(store.founderLeases.has(TENANT));
      return real(...args);
    });
    expect(await mirror.resolve(input)).toMatchObject({ userId, status: 'active' });
    expect(held).toEqual([true]);
    expect(store.founderLeases.has(TENANT)).toBe(false);
  }, 15_000);
});

describe('A close the system makes signs the person out of every workspace and portal session (PROD-U40 F2)', () => {
  beforeEach(async () => {
    store.cursors.set(
      lockoutPinnedCursor(STAFF_ZORG),
      new Date(Date.now() - 3_600_000).toISOString(),
    );
    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');
  });

  it('a sync that closes a person signs them out after the tenant lease is released', async () => {
    const held: boolean[] = [];
    signOuts.signOutEverywhere = () => {
      held.push(store.founderLeases.has(TENANT));
      return Promise.resolve();
    };
    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));

    await mirror.syncUser('z1');

    expect(held).toEqual([false]);
  });

  it('a sync that copies a deactivate made in the ZITADEL console signs the person out', async () => {
    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));

    expect(await mirror.syncUser('z1')).toBe(true);

    expect(store.users[0]?.status).toBe('inactive');
    expect(signOuts.signedOut).toEqual(['z1']);
  });

  it('a reconcile pass that deactivates a missing person signs them out after the lease', async () => {
    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));
    zitadel.hiddenFromList.add('z1');
    zitadel.users.set('live', zUser('live'));
    const held: boolean[] = [];
    signOuts.signOutEverywhere = () => {
      held.push(store.founderLeases.has(TENANT));
      return Promise.resolve();
    };

    await mirror.reconcile();

    expect(held).toEqual([false]);
  });

  it('a sync that copies a console lock (an admin lock) signs the person out', async () => {
    zitadel.users.set('z1', zUser('z1', { status: 'inactive', locked: true, changedAt: null }));

    await mirror.syncUser('z1');

    expect(store.users[0]).toMatchObject({ status: 'inactive', lockReason: 'admin' });
    expect(signOuts.signedOut).toEqual(['z1']);
  });

  it('keeps: a lock ZITADEL set after failed sign-ins does not sign the person out (a password guesser must not end real sessions)', async () => {
    zitadel.users.set(
      'z1',
      zUser('z1', { status: 'inactive', locked: true, changedAt: new Date(Date.now() - 60_000) }),
    );

    await mirror.syncUser('z1');

    expect(store.users[0]).toMatchObject({ lockReason: 'failed_sign_ins' });
    expect(signOuts.signedOut).toEqual([]);
  });

  it('a reconcile pass that deactivates a person missing from the listing signs them out', async () => {
    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));
    zitadel.hiddenFromList.add('z1');
    zitadel.users.set('live', zUser('live'));

    await mirror.reconcile();

    expect(store.users.find((u) => u.zitadelUserId === 'z1')?.status).toBe('inactive');
    expect(signOuts.signedOut).toEqual(['z1']);
  });

  it('keeps: a sync that changes nothing about access, or reopens the person, signs nobody out', async () => {
    zitadel.users.set('z1', zUser('z1', { displayName: 'Renamed' }));
    await mirror.syncUser('z1');
    expect(signOuts.signedOut).toEqual([]);
    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));
    await mirror.syncUser('z1');
    signOuts.signedOut = [];

    zitadel.users.set('z1', zUser('z1'));
    await mirror.syncUser('z1');

    expect(store.users[0]?.status).toBe('active');
    expect(signOuts.signedOut).toEqual([]);
  });

  it('a reconcile pass that finds a missing person locked after failed sign-ins records the timed lock and signs nobody out', async () => {
    zitadel.users.set(
      'z1',
      zUser('z1', { status: 'inactive', locked: true, changedAt: new Date(Date.now() - 60_000) }),
    );
    zitadel.hiddenFromList.add('z1');
    zitadel.users.set('live', zUser('live'));

    await mirror.reconcile();

    expect(store.users.find((u) => u.zitadelUserId === 'z1')).toMatchObject({
      status: 'inactive',
      lockReason: 'failed_sign_ins',
    });
    expect(signOuts.signedOut).toEqual([]);
  });

  it('a lock whose second read fails is left for the next pass, and nobody is signed out on a guess', async () => {
    zitadel.users.set(
      'z1',
      zUser('z1', { status: 'inactive', locked: true, changedAt: new Date(Date.now() - 60_000) }),
    );
    const realGetUser = zitadel.getUser.bind(zitadel);
    let reads = 0;
    vi.spyOn(zitadel, 'getUser').mockImplementation(async (id) => {
      reads += 1;
      if (reads === 2) throw new Error('zitadel down');
      return realGetUser(id);
    });
    const warns = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await mirror.syncUser('z1');

    expect(store.users[0]?.status).toBe('active');
    expect(signOuts.signedOut).toEqual([]);
    warns.mockRestore();
  });

  it('a failed sign-out still writes the close; the API already refuses the person', async () => {
    signOuts.failNext = new Error('valkey down');
    zitadel.users.set('z1', zUser('z1', { status: 'inactive' }));
    const warns = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(await mirror.syncUser('z1')).toBe(true);

    expect(store.users[0]?.status).toBe('inactive');
    expect(warns).toHaveBeenCalledWith(expect.stringContaining('Ending the sessions'));
    warns.mockRestore();
  });

  it('a role set that fails and closes the person signs them out', async () => {
    zitadel.grants.set('z1', ['accountant']);
    const id = store.users[0]!.id;
    const realSetGrants = zitadel.setGrants.bind(zitadel);
    vi.spyOn(zitadel, 'setGrants').mockImplementationOnce(async (...args) => {
      await realSetGrants(...args);
      const row = store.users[0]!;
      await store.updateUser(tx, id, {
        email: row.email,
        displayName: 'Changed Meanwhile',
        status: row.status,
      });
    });

    await mirror.setRoles(scope, systemActor('test'), id, ['finance']).catch(() => undefined);

    expect(store.users[0]).toMatchObject({ identityReviewRequired: true });
    expect(signOuts.signedOut).toEqual(['z1']);
  });
});
