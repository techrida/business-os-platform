// Tests for the admin-user review fixes: an invite that grants roles needs `admin.roles.write`, a
// half-finished invite can be repaired by inviting again, and emailOf answers only for active users.
// The emailOf test runs the real SQL in a Postgres test database (needs Docker), and the ADR 0027 test runs the
// store's tenant-scoped SQL against the real migrations (0013), so a wrong ON CONFLICT target fails (42P10):
//   pnpm --filter @bos/api exec vitest run src/platform/users/admin-users.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { AdminUserSchema, type Permission, type RoleKey } from '@bos/contracts';
import {
  departments,
  idpOrgs,
  notifications,
  organizations,
  parties,
  partyRoles,
  tenants,
  userEntities,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import { AuthzService } from '../authz/authz.service';
import type { RoleCache } from '../authz/role-cache';
import type { Db } from '../db/db.module';
import { systemActor, withTx } from '../db/tx';
import { bindIdentity, bindPrincipal, runWithRequestStore } from '../tenancy/request-context';
import { AdminUsersController } from './admin-users.controller';
import { UserMirror } from './user-mirror';
import { UserStatusService } from './user-status';
import type { UsersSyncData } from './users.constants';
import {
  CUST_IDP,
  FakeUsersStore,
  FakeZitadel,
  STAFF_IDP,
  STAFF_ORG,
  STAFF_ZORG,
  TENANT,
  applyZitadelStatusTransition,
  fakeDb,
  FakeSignOutMarks,
  fakeQueue,
  zUser,
} from './users.fakes';
import { UsersService } from './users.service';
import { SqlUsersStore } from './users.store';
import {
  type CreateHumanInput,
  type SecondFactorsRemoved,
  SecondFactorsResetIncomplete,
  type ZitadelAdminClient,
  ZitadelHttpError,
  type ZitadelUser,
  type ZitadelUserPage,
} from './zitadel-admin.client';

const NOTHING_REMOVED: SecondFactorsRemoved = {
  totp: false,
  u2f: 0,
  otpSms: false,
  otpEmail: false,
  passkeys: 0,
  sessionsEnded: 0,
};

/** ZITADEL that remembers who it created and answers 409 for a second createHuman of one email. */
class RepairableZitadel {
  users = new Map<string, ZitadelUser>();
  grants = new Map<string, RoleKey[]>();
  grantOrgs = new Map<string, string>();
  inviteCodes: string[] = [];
  resetEmails: string[] = [];
  createCalls = 0;
  failSetGrantsOnce = false;
  pageSize = 1; // one user per page, so finding the user has to walk the pages
  private seq = 0;
  /** Users with a password, passkey, second factor or IdP link (ListAuthenticationMethodTypes is not empty). */
  enrolled = new Set<string>();
  hasSignInMethod(id: string) {
    return Promise.resolve(this.enrolled.has(id));
  }
  /** Ids DeleteUser was called with; an unknown id resolves, as the client turns ZITADEL's 404 into "already gone". */
  deleted: string[] = [];
  deleteUser(id: string) {
    this.deleted.push(id);
    this.users.delete(id);
    return Promise.resolve();
  }

  createHuman(orgId: string, input: CreateHumanInput) {
    this.createCalls += 1;
    for (const u of this.users.values()) {
      if (u.email === input.email) {
        return Promise.reject(new ZitadelHttpError('/CreateUser', 409, 'ALREADY_EXISTS'));
      }
    }
    this.seq += 1;
    const id = `z-created-${this.seq}`;
    this.users.set(id, {
      id,
      orgId,
      email: input.email,
      displayName: `${input.givenName} ${input.familyName}`,
      status: 'invited',
      createdAt: null,
    });
    return Promise.resolve(id);
  }
  setGrants(userId: string, orgId: string, roles: readonly RoleKey[]) {
    if (this.failSetGrantsOnce) {
      this.failSetGrantsOnce = false;
      return Promise.reject(new Error('ZITADEL 503 during setGrants'));
    }
    this.grants.set(userId, [...roles]);
    this.grantOrgs.set(userId, orgId);
    return Promise.resolve();
  }
  sendInviteCode(userId: string) {
    this.inviteCodes.push(userId);
    return Promise.resolve();
  }
  getUser(userId: string) {
    return Promise.resolve(this.users.get(userId) ?? null);
  }
  listGrants(userId: string, orgId: string) {
    if (!orgId) return Promise.resolve([]);
    const ownerOrg = this.grantOrgs.get(userId) ?? this.users.get(userId)?.orgId;
    if (ownerOrg !== undefined && ownerOrg !== orgId) return Promise.resolve([]);
    return Promise.resolve([...(this.grants.get(userId) ?? [])]);
  }
  sendPasswordReset(userId: string) {
    this.resetEmails.push(userId);
    return Promise.resolve();
  }
  /** ListAuthenticationMethodTypes per user; a user missing here has none. */
  methodTypes = new Map<string, string[]>();
  authenticationMethodTypes(userId: string) {
    return Promise.resolve([...(this.methodTypes.get(userId) ?? [])]);
  }
  /** What each user has enrolled and how many sessions they hold; resetSecondFactors removes it all. */
  secondFactors = new Map<string, SecondFactorsRemoved>();
  /** Ids resetSecondFactors was called with. */
  twoStepResets: string[] = [];
  /** A ZITADEL error the next resetSecondFactors answers with, once. */
  failNextReset: Error | null = null;
  resetSecondFactors(userId: string): Promise<SecondFactorsRemoved> {
    this.twoStepResets.push(userId);
    if (this.failNextReset) {
      const error = this.failNextReset;
      this.failNextReset = null;
      return Promise.reject(error);
    }
    const removed = this.secondFactors.get(userId) ?? NOTHING_REMOVED;
    this.secondFactors.set(userId, NOTHING_REMOVED);
    return Promise.resolve(removed);
  }
  statusCalls: string[] = [];
  /** A ZITADEL error the next status call answers with, once. */
  failNextStatusCall: Error | null = null;
  private setState(userId: string, call: 'lock' | 'unlock' | 'deactivate' | 'reactivate') {
    if (this.failNextStatusCall) {
      const error = this.failNextStatusCall;
      this.failNextStatusCall = null;
      return Promise.reject(error);
    }
    try {
      applyZitadelStatusTransition(this.users.get(userId), call);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.statusCalls.push(`${call}:${userId}`);
    return Promise.resolve();
  }
  lockUser(userId: string) {
    return this.setState(userId, 'lock');
  }
  unlockUser(userId: string) {
    return this.setState(userId, 'unlock');
  }
  deactivateUser(userId: string) {
    return this.setState(userId, 'deactivate');
  }
  reactivateUser(userId: string) {
    return this.setState(userId, 'reactivate');
  }
  listUsers(orgId: string, cursor?: string | null): Promise<ZitadelUserPage> {
    const all = [...this.users.values()].filter((u) => u.orgId === orgId);
    const offset = cursor ? Number(cursor) : 0;
    const users = all.slice(offset, offset + this.pageSize);
    const next = offset + users.length;
    return Promise.resolve({ users, nextCursor: next < all.length ? String(next) : null });
  }
}

class TestAuthz extends AuthzService {
  invalidations = 0;
  override invalidate(): Promise<void> {
    this.invalidations += 1;
    return Promise.resolve();
  }
}

const ADMIN = '00000000-0000-4000-9000-0000000000ad';
const NEW_USER = {
  email: 'asha@techrida.test',
  givenName: 'Asha',
  familyName: 'Rai',
};

/** What the role cache says the stored admin may do now; asAdmin sets it to the permissions it binds. */
let liveAdminGrants = new Map<Permission, 'all'>();

/** Runs `fn` as an active admin holding exactly `permissions`, as the tenancy interceptor would bind it. */
function asAdmin<T>(permissions: Permission[], fn: () => Promise<T>): Promise<T> {
  liveAdminGrants = new Map(permissions.map((p) => [p, 'all' as const]));
  return runWithRequestStore('corr-12345678', () => {
    bindIdentity({
      tenantId: TENANT,
      organizationId: STAFF_ORG,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: STAFF_IDP,
      userId: 'zitadel-admin',
      roles: [],
      departmentId: null,
      tokenExp: 1_900_000_000,
    });
    bindPrincipal({
      userId: ADMIN,
      zitadelUserId: 'zitadel-admin',
      tenantId: TENANT,
      organizationId: STAFF_ORG,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: STAFF_IDP,
      roles: [],
      departmentId: null,
      status: 'active',
      grants: new Map(permissions.map((p) => [p, 'all' as const])),
    });
    return fn();
  });
}

let db: ReturnType<typeof fakeDb>;
let store: FakeUsersStore;
let liveStore: FakeUsersStore;
let zitadel: RepairableZitadel;
let authz: TestAuthz;
let controller: AdminUsersController;
let audit: AuditService;
let signOuts: FakeSignOutMarks;

beforeEach(() => {
  store = new FakeUsersStore();
  zitadel = new RepairableZitadel();
  db = fakeDb();
  signOuts = new FakeSignOutMarks();
  const client = zitadel as never;
  const mirror = new UserMirror(
    db,
    store,
    client,
    fakeQueue() as unknown as Queue<UsersSyncData>,
    new FakeSignOutMarks(),
  );
  authz = new TestAuthz(db, {} as RoleCache);
  audit = new AuditService(db);
  // The admin the tests act as is a stored, active Founder of the staff entity in its own store: the role writes re-read it.
  liveStore = new FakeUsersStore();
  liveStore.users.push({
    id: ADMIN,
    tenantId: TENANT,
    idpOrgId: STAFF_IDP,
    zitadelUserId: 'zitadel-admin',
    email: 'admin@techrida.test',
    displayName: 'Admin',
    status: 'active',
  });
  liveStore.roles.set(ADMIN, ['founder']);
  liveStore.memberships.push({
    tenantId: TENANT,
    userId: ADMIN,
    organizationId: STAFF_ORG,
    isDefault: true,
    roleKeys: null,
    departmentId: null,
  });
  liveAdminGrants = new Map();
  const roleCache = { grantsFor: () => Promise.resolve(liveAdminGrants) } as unknown as RoleCache;
  controller = new AdminUsersController(
    new UsersService(mirror, store, client, db, audit, signOuts),
    authz,
    liveStore,
    roleCache,
    new UserStatusService(db, store, client, audit, signOuts),
  );
});

describe('GET /v1/admin/users validation', () => {
  it.each([
    { q: 'z'.repeat(201) },
    { q: ['a', 'b'] },
    { status: 'disabled' },
    { role: 'owner' },
    { departmentId: 'invalid' },
    { sort: 'email' },
    { page: '0' },
    { page: '10001' },
    { limit: '201' },
    { limit: ['10'] },
    { after: ADMIN, sort: 'name' },
    { after: ADMIN, page: '1' },
    { status: ['active', 'disabled'] },
    { role: ['sales', 'owner'] },
    { q: ['a', 'b'] },
    { unknown: 'x' },
  ])('rejects invalid directory parameters %#', async (query) => {
    await expect(controller.list(query, { setHeader: vi.fn() })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('trims search and passes validated filters and pagination to the store', async () => {
    const list = vi.spyOn(store, 'list');
    await asAdmin(['admin.users.read'], () =>
      controller.list(
        {
          q: '  aB  ',
          status: 'active',
          role: 'sales',
          departmentId: ADMIN,
          sort: 'lastActive',
          page: '3',
          limit: '10',
        },
        { setHeader: vi.fn() },
      ),
    );
    expect(list).toHaveBeenCalledWith(
      { tenantId: TENANT, organizationId: STAFF_ORG },
      {
        q: 'aB',
        status: ['active'],
        role: ['sales'],
        departmentId: ADMIN,
        sort: 'lastActive',
        page: 3,
        limit: 10,
      },
    );
  });

  it('accepts repeated status and role params, drops empties and duplicates, and ignores a one-letter search', async () => {
    const list = vi.spyOn(store, 'list');
    await asAdmin(['admin.users.read'], () =>
      controller.list(
        {
          q: 'a',
          status: ['active', 'invited', 'active', ''],
          role: ['sales', 'finance'],
        },
        { setHeader: vi.fn() },
      ),
    );
    expect(list).toHaveBeenCalledWith(
      { tenantId: TENANT, organizationId: STAFF_ORG },
      { status: ['active', 'invited'], role: ['sales', 'finance'], limit: 50 },
    );
  });
});

describe('GET /v1/admin/users total', () => {
  const listed = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `00000000-0000-4000-9000-${String(i + 1).padStart(12, '0')}`,
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
      zitadelUserId: `z-${i}`,
      email: null,
      displayName: `Person ${i + 1}`,
      status: 'active' as const,
      roles: [],
      department: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastActiveAt: null,
    }));

  it('sends the store total as X-Total-Count, not the size of this page', async () => {
    vi.spyOn(store, 'list').mockResolvedValue({ rows: listed(3), total: 7 });
    const res = { setHeader: vi.fn() };
    const page = await asAdmin(['admin.users.read'], () =>
      controller.list({ status: 'active', sort: 'name', limit: '2' }, res),
    );
    expect(res.setHeader).toHaveBeenCalledWith('X-Total-Count', '7');
    expect(page.items).toHaveLength(2);
    expect(page.nextPage).toBe(2);
  });

  it('reports zero on an empty page', async () => {
    vi.spyOn(store, 'list').mockResolvedValue({ rows: [], total: 0 });
    const res = { setHeader: vi.fn() };
    const page = await asAdmin(['admin.users.read'], () => controller.list({}, res));
    expect(res.setHeader).toHaveBeenCalledWith('X-Total-Count', '0');
    expect(page).toEqual({ items: [], nextAfter: null, nextPage: null });
  });
});

describe('POST /v1/admin/users/:id/password-reset', () => {
  const adminGrant = ['admin.roles.write'] as const;

  // ZITADEL refuses a reset for an open invite, so these targets have accepted theirs.
  async function inviteForReset() {
    const invited = await asAdmin(['admin.users.invite'], () =>
      controller.invite({ ...NEW_USER, roles: [] }),
    );
    const target = store.users.find(({ id }) => id === invited.userId)!;
    target.status = 'active';
    zitadel.users.get(target.zitadelUserId)!.status = 'active';
    return invited;
  }

  it('requires the administrative grant and audits the target before requesting email', async () => {
    const { userId } = await inviteForReset();
    const record = vi.spyOn(audit, 'record').mockResolvedValue(undefined);
    await expect(
      asAdmin(['admin.users.read'], () => controller.sendPasswordReset(userId)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(zitadel.resetEmails).toEqual([]);
    const send = vi.spyOn(zitadel, 'sendPasswordReset');
    await asAdmin([...adminGrant], () => controller.sendPasswordReset(userId));
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.password_reset_requested',
      entityType: 'users',
      entityId: userId,
    });
    expect(record.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]!);
    expect(zitadel.resetEmails).toEqual([store.users[0]!.zitadelUserId]);
  });

  it('rejects a different tenant and a target deactivated in either the mirror or ZITADEL', async () => {
    const { userId } = await inviteForReset();
    const target = store.users[0]!;
    const live = zitadel.users.get(target.zitadelUserId)!;
    const reset = () => asAdmin([...adminGrant], () => controller.sendPasswordReset(userId));
    target.tenantId = randomUUID();
    await expect(reset()).rejects.toBeInstanceOf(NotFoundException);
    target.tenantId = TENANT;
    target.status = 'inactive';
    await expect(reset()).rejects.toBeInstanceOf(ConflictException);
    target.status = 'active';
    live.status = 'inactive';
    await expect(reset()).rejects.toBeInstanceOf(ConflictException);
    expect(zitadel.resetEmails).toEqual([]);
  });

  it('rejects an invited user in either the mirror or ZITADEL without auditing', async () => {
    const { userId } = await inviteForReset();
    const target = store.users[0]!;
    const live = zitadel.users.get(target.zitadelUserId)!;
    const record = vi.spyOn(audit, 'record').mockResolvedValue(undefined);
    const reset = () => asAdmin([...adminGrant], () => controller.sendPasswordReset(userId));
    target.status = 'invited';
    await expect(reset()).rejects.toBeInstanceOf(ConflictException);
    target.status = 'active';
    live.status = 'invited';
    await expect(reset()).rejects.toBeInstanceOf(ConflictException);
    expect(record).not.toHaveBeenCalled();
    expect(zitadel.resetEmails).toEqual([]);
  });

  it('keeps the audit when the provider fails and exposes only a fixed error', async () => {
    const { userId } = await inviteForReset();
    const record = vi.spyOn(audit, 'record').mockResolvedValue(undefined);
    vi.spyOn(zitadel, 'sendPasswordReset').mockRejectedValue(new Error('provider failure detail'));
    await expect(
      asAdmin([...adminGrant], () => controller.sendPasswordReset(userId)),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(record).toHaveBeenCalledOnce();
  });
});

describe('POST /v1/admin/users/:id/resend-invite', () => {
  const invite = async () => {
    const { userId } = await asAdmin(['admin.users.invite'], () =>
      controller.invite({ ...NEW_USER, roles: [] }),
    );
    const zitadelUserId = store.users.find((u) => u.id === userId)!.zitadelUserId;
    return { userId, zitadelUserId };
  };
  const resend = (id: string, permissions: Permission[] = ['admin.users.invite']) =>
    asAdmin(permissions, () =>
      controller.resendInvite(id).then(
        () => null,
        (e: unknown) => e,
      ),
    );

  it('sends the invite email again for an invited user and audits the request first', async () => {
    const { userId, zitadelUserId } = await invite();
    zitadel.inviteCodes.length = 0;
    const record = vi.spyOn(audit, 'record');
    const send = vi.spyOn(zitadel, 'sendInviteCode');

    expect(await resend(userId)).toBeNull();

    expect(zitadel.inviteCodes).toEqual([zitadelUserId]);
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.invite_resent',
      entityType: 'users',
      entityId: userId,
    });
    expect(record.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]!);
    expect(store.users.find((u) => u.id === userId)?.status).toBe('invited');
  });

  it('accepts a LIVE active user with no sign-in method, as ZITADEL v4.20.8 reports a new invite', async () => {
    const { userId, zitadelUserId } = await invite();
    zitadel.users.get(zitadelUserId)!.status = 'active';
    zitadel.inviteCodes.length = 0;

    expect(await resend(userId)).toBeNull();
    expect(zitadel.inviteCodes).toEqual([zitadelUserId]);
  });

  it('refuses 409 once the invitation was accepted, in the mirror or in ZITADEL', async () => {
    const { userId, zitadelUserId } = await invite();
    const target = store.users.find((u) => u.id === userId)!;
    const live = zitadel.users.get(zitadelUserId)!;
    const record = vi.spyOn(audit, 'record');

    target.status = 'active';
    const mirrorError = await resend(userId);
    expect(mirrorError).toBeInstanceOf(ConflictException);
    expect((mirrorError as ConflictException).getResponse()).toMatchObject({
      code: 'invite_accepted',
    });

    target.status = 'invited';
    live.status = 'active';
    zitadel.enrolled.add(zitadelUserId);
    const liveError = await resend(userId);
    expect(liveError).toBeInstanceOf(ConflictException);
    expect((liveError as ConflictException).getResponse()).toMatchObject({
      code: 'invite_accepted',
    });

    expect(record).not.toHaveBeenCalled();
    expect(zitadel.inviteCodes).toHaveLength(1);
  });

  it('refuses 409 a deactivated user in the mirror or in ZITADEL without sending', async () => {
    const { userId, zitadelUserId } = await invite();
    const target = store.users.find((u) => u.id === userId)!;
    const live = zitadel.users.get(zitadelUserId)!;

    target.status = 'inactive';
    expect(await resend(userId)).toBeInstanceOf(ConflictException);

    target.status = 'invited';
    live.status = 'inactive';
    expect(await resend(userId)).toBeInstanceOf(ConflictException);
    expect(zitadel.inviteCodes).toHaveLength(1);
  });

  it('refuses an unknown, other-tenant, portal, hidden or machine user with 404', async () => {
    const { userId, zitadelUserId } = await invite();
    const target = store.users.find((u) => u.id === userId)!;
    const live = zitadel.users.get(zitadelUserId)!;

    expect(await resend(randomUUID())).toBeInstanceOf(NotFoundException);
    target.tenantId = randomUUID();
    expect(await resend(userId)).toBeInstanceOf(NotFoundException);
    target.tenantId = TENANT;
    target.idpOrgId = CUST_IDP;
    expect(await resend(userId)).toBeInstanceOf(NotFoundException);
    target.idpOrgId = STAFF_IDP;
    target.hiddenReason = 'service_account';
    expect(await resend(userId)).toBeInstanceOf(NotFoundException);
    target.hiddenReason = null;
    live.machine = true;
    expect(await resend(userId)).toBeInstanceOf(NotFoundException);
    delete live.machine;
    live.orgId = 'some-other-org';
    expect(await resend(userId)).toBeInstanceOf(NotFoundException);
    expect(zitadel.inviteCodes).toHaveLength(1);
  });

  it('requires admin.users.invite before touching ZITADEL', async () => {
    const { userId } = await invite();
    zitadel.inviteCodes.length = 0;

    expect(await resend(userId, ['admin.users.read'])).toBeInstanceOf(ForbiddenException);
    expect(zitadel.inviteCodes).toEqual([]);
  });

  it('refuses 403 when the caller lost admin.users.invite since their token, before ZITADEL or audit', async () => {
    const { userId } = await invite();
    const record = vi.spyOn(audit, 'record');
    const before = await asAdmin(['admin.users.invite'], () => {
      liveAdminGrants = new Map();
      return controller.resendInvite(userId);
    }).catch((e: unknown) => e);
    expect(before).toBeInstanceOf(ForbiddenException);

    // Taken away while ZITADEL was being read: the check just before the audit and send refuses.
    const getUser = zitadel.getUser.bind(zitadel);
    vi.spyOn(zitadel, 'getUser').mockImplementation((id: string) => {
      liveAdminGrants = new Map();
      return getUser(id);
    });
    expect(await resend(userId)).toBeInstanceOf(ForbiddenException);
    expect(record).not.toHaveBeenCalled();
    expect(zitadel.inviteCodes).toHaveLength(1);
  });

  it('turns a ZITADEL read or send failure into a 503 without its detail, keeping the audit', async () => {
    const { userId, zitadelUserId } = await invite();
    const record = vi.spyOn(audit, 'record');

    vi.spyOn(zitadel, 'getUser').mockRejectedValueOnce(new Error('provider failure detail'));
    const readError = await resend(userId);
    expect(readError).toBeInstanceOf(ServiceUnavailableException);
    expect((readError as ServiceUnavailableException).message).not.toContain('provider failure');

    vi.spyOn(zitadel, 'sendInviteCode').mockRejectedValueOnce(new Error('provider failure detail'));
    const sendError = await resend(userId);
    expect(sendError).toBeInstanceOf(ServiceUnavailableException);
    expect((sendError as ServiceUnavailableException).message).toBe(
      'Could not send an invitation email. Try again.',
    );
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.invite_resent',
      entityType: 'users',
      entityId: userId,
    });

    zitadel.users.get(zitadelUserId)!.status = 'active';
    vi.spyOn(zitadel, 'hasSignInMethod').mockRejectedValueOnce(
      new Error('provider failure detail'),
    );
    const methodError = await resend(userId);
    expect(methodError).toBeInstanceOf(ServiceUnavailableException);
  });

  it('reports canResendInvite in the summary to any holder of admin.users.invite', async () => {
    const yes = await asAdmin(['admin.users.read', 'admin.users.invite'], () =>
      controller.summary(),
    );
    expect(yes.canResendInvite).toBe(true);
    const no = await asAdmin(['admin.users.read'], () => controller.summary());
    expect(no.canResendInvite).toBe(false);
  });
});

describe('POST /v1/admin/users/:id/reset-two-step (PROD-U36)', () => {
  const TARGET = '00000000-0000-4000-9000-000000000401';
  const PASSWORD = 'AUTHENTICATION_METHOD_TYPE_PASSWORD';
  const ENROLLED: SecondFactorsRemoved = {
    totp: true,
    u2f: 1,
    otpSms: false,
    otpEmail: true,
    passkeys: 1,
    sessionsEnded: 2,
  };

  const addTarget = (
    over: Partial<{
      id: string;
      tenantId: string;
      idpOrgId: string;
      status: 'active' | 'invited' | 'inactive';
      lockReason: 'failed_sign_ins' | 'admin';
      hiddenReason: 'service_account' | 'first_instance_admin';
      live: Partial<ZitadelUser>;
      methods: string[];
    }> = {},
  ) => {
    const id = over.id ?? TARGET;
    const zitadelUserId = `z-${id}`;
    const status = over.status ?? 'active';
    store.users.push({
      id,
      tenantId: over.tenantId ?? TENANT,
      idpOrgId: over.idpOrgId ?? STAFF_IDP,
      zitadelUserId,
      email: 'mina@techrida.test',
      displayName: 'Mina Gurung',
      status,
      lockReason: over.lockReason ?? null,
      lockedUntil: null,
      hiddenReason: over.hiddenReason ?? null,
    });
    zitadel.users.set(zitadelUserId, {
      id: zitadelUserId,
      orgId: STAFF_ZORG,
      email: 'mina@techrida.test',
      displayName: 'Mina Gurung',
      status: over.lockReason ? 'inactive' : status,
      locked: over.lockReason !== undefined,
      createdAt: null,
      ...over.live,
    });
    zitadel.methodTypes.set(
      zitadelUserId,
      over.methods ?? [
        PASSWORD,
        'AUTHENTICATION_METHOD_TYPE_TOTP',
        'AUTHENTICATION_METHOD_TYPE_U2F',
      ],
    );
    zitadel.secondFactors.set(zitadelUserId, ENROLLED);
    return zitadelUserId;
  };

  const reset = (id = TARGET, permissions: Permission[] = ['admin.roles.write']) =>
    asAdmin(permissions, () => controller.resetTwoStep(id)).then(
      () => null,
      (e: unknown) => e,
    );

  const auditActions = (record: { mock: { calls: unknown[][] } }) =>
    record.mock.calls.map((c) => (c[1] as { action: string }).action);

  it('removes every second factor and passkey, ends the sessions, and audits the request before and the counts after', async () => {
    const zitadelUserId = addTarget();
    const record = vi.spyOn(audit, 'record');
    const openDuring: number[] = [];
    for (const method of ['getUser', 'authenticationMethodTypes', 'resetSecondFactors'] as const) {
      const real = zitadel[method].bind(zitadel) as (id: string) => Promise<unknown>;
      vi.spyOn(zitadel, method).mockImplementation(((id: string) => {
        openDuring.push(db.open);
        return real(id);
      }) as never);
    }

    expect(await reset()).toBeNull();

    expect(zitadel.twoStepResets).toEqual([zitadelUserId]);
    expect(openDuring).toEqual([0, 0, 0]);
    expect(record).toHaveBeenNthCalledWith(1, expect.anything(), {
      action: 'users.two_step_reset_requested',
      entityType: 'users',
      entityId: TARGET,
    });
    expect(record).toHaveBeenNthCalledWith(2, expect.anything(), {
      action: 'users.two_step_reset',
      entityType: 'users',
      entityId: TARGET,
      after: ENROLLED,
    });
    expect(record.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(zitadel.resetSecondFactors).mock.invocationCallOrder[0]!,
    );
    // The mirror row is left as it was: the person keeps their status and roles.
    expect(store.users.find((u) => u.id === TARGET)?.status).toBe('active');
    expect(store.authzBumps).toBe(0);
  });

  it('answers 204 again on a retry once everything is gone, recording zero counts', async () => {
    addTarget();
    expect(await reset()).toBeNull();
    const record = vi.spyOn(audit, 'record');

    expect(await reset()).toBeNull();

    expect(zitadel.twoStepResets).toHaveLength(2);
    expect(record).toHaveBeenLastCalledWith(expect.anything(), {
      action: 'users.two_step_reset',
      entityType: 'users',
      entityId: TARGET,
      after: NOTHING_REMOVED,
    });
  });

  it('allows a person locked after too many wrong codes', async () => {
    addTarget({ status: 'inactive', lockReason: 'failed_sign_ins' });
    expect(await reset()).toBeNull();
    expect(zitadel.twoStepResets).toEqual([`z-${TARGET}`]);
  });

  it('refuses 409 own_account for the caller themselves', async () => {
    addTarget({ id: ADMIN });
    const error = await reset(ADMIN);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'own_account' });
    expect(zitadel.twoStepResets).toEqual([]);
  });

  it.each(['service_account', 'first_instance_admin'] as const)(
    'answers 404 for a hidden %s row, which is not in the directory',
    async (hiddenReason) => {
      addTarget({ hiddenReason });
      // The store returns hidden rows: the refusal comes from the guard, not from a missing row.
      expect((await store.findById(db, store.scope, TARGET))?.hiddenReason).toBe(hiddenReason);
      expect(await reset()).toBeInstanceOf(NotFoundException);
      expect(zitadel.twoStepResets).toEqual([]);
    },
  );

  it('refuses 409 an invited person and a deactivated person', async () => {
    addTarget({ status: 'invited' });
    const invited = await reset();
    expect(invited).toBeInstanceOf(ConflictException);
    expect((invited as Error).message).toBe('This user has not accepted their invitation yet');

    store.users[0]!.status = 'inactive';
    const deactivated = await reset();
    expect(deactivated).toBeInstanceOf(ConflictException);
    expect((deactivated as Error).message).toBe('This user is deactivated');
    expect(zitadel.twoStepResets).toEqual([]);
  });

  it('refuses 409 when ZITADEL already holds the person deactivated or invited while the row still shows active', async () => {
    const zitadelUserId = addTarget({ live: { status: 'inactive', locked: false } });
    const record = vi.spyOn(audit, 'record');
    const deactivated = await reset();
    expect(deactivated).toBeInstanceOf(ConflictException);
    expect((deactivated as Error).message).toBe('This user is deactivated');

    zitadel.users.get(zitadelUserId)!.status = 'invited';
    const invited = await reset();
    expect(invited).toBeInstanceOf(ConflictException);
    expect((invited as Error).message).toBe('This user has not accepted their invitation yet');

    expect(zitadel.twoStepResets).toEqual([]);
    expect(record).not.toHaveBeenCalled();
  });

  it('refuses 409 when the row is deactivated while ZITADEL is being read, before the request audit', async () => {
    addTarget();
    const record = vi.spyOn(audit, 'record');
    const getUser = zitadel.getUser.bind(zitadel);
    vi.spyOn(zitadel, 'getUser').mockImplementation((id: string) => {
      store.users[0]!.status = 'inactive';
      return getUser(id);
    });

    const error = await reset();

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as Error).message).toBe('This user is deactivated');
    expect(zitadel.twoStepResets).toEqual([]);
    expect(record).not.toHaveBeenCalled();
  });

  it('answers 404 for a portal user and for an id of another tenant', async () => {
    addTarget({ idpOrgId: CUST_IDP });
    expect(await reset()).toBeInstanceOf(NotFoundException);
    store.users[0]!.idpOrgId = STAFF_IDP;
    store.users[0]!.tenantId = randomUUID();
    expect(await reset()).toBeInstanceOf(NotFoundException);
    expect(zitadel.twoStepResets).toEqual([]);
  });

  it('answers 404 when ZITADEL has no such user, places them in another org, or holds a machine user', async () => {
    const zitadelUserId = addTarget({ live: { orgId: 'z-other' } });
    expect(await reset()).toBeInstanceOf(NotFoundException);
    zitadel.users.get(zitadelUserId)!.orgId = STAFF_ZORG;
    zitadel.users.get(zitadelUserId)!.machine = true;
    expect(await reset()).toBeInstanceOf(NotFoundException);
    zitadel.users.delete(zitadelUserId);
    expect(await reset()).toBeInstanceOf(NotFoundException);
    expect(zitadel.twoStepResets).toEqual([]);
  });

  it('refuses 409 no_password for a passkey-only person and removes nothing', async () => {
    addTarget({ methods: ['AUTHENTICATION_METHOD_TYPE_PASSKEY'] });
    const record = vi.spyOn(audit, 'record');
    const error = await reset();
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'no_password' });
    expect(zitadel.twoStepResets).toEqual([]);
    expect(record).not.toHaveBeenCalled();
  });

  it('allows a person who signs in through an identity provider and has no password', async () => {
    addTarget({
      methods: ['AUTHENTICATION_METHOD_TYPE_IDP', 'AUTHENTICATION_METHOD_TYPE_PASSKEY'],
    });
    expect(await reset()).toBeNull();
  });

  it('refuses 403 a caller without company-wide admin.roles.write', async () => {
    addTarget();
    expect(await reset(TARGET, ['admin.users.read', 'admin.users.invite'])).toBeInstanceOf(
      ForbiddenException,
    );
    expect(zitadel.twoStepResets).toEqual([]);
  });

  it('refuses 403 when the caller lost the grant since their token, before any ZITADEL write', async () => {
    addTarget();
    const record = vi.spyOn(audit, 'record');
    const before = await asAdmin(['admin.roles.write'], () => {
      liveAdminGrants = new Map();
      return controller.resetTwoStep(TARGET);
    }).catch((e: unknown) => e);
    expect(before).toBeInstanceOf(ForbiddenException);

    // Taken away while ZITADEL was being read: the check just before the writes refuses.
    const getUser = zitadel.getUser.bind(zitadel);
    vi.spyOn(zitadel, 'getUser').mockImplementation((id: string) => {
      liveAdminGrants = new Map();
      return getUser(id);
    });
    expect(await reset()).toBeInstanceOf(ForbiddenException);
    expect(zitadel.twoStepResets).toEqual([]);
    expect(record).not.toHaveBeenCalled();
  });

  it('answers 503 with no ZITADEL text when a remove fails, keeping the request audit and writing no result row', async () => {
    addTarget();
    const record = vi.spyOn(audit, 'record');
    zitadel.failNextReset = new ZitadelHttpError('/RemoveTOTP', 503, 'internal detail of zitadel');

    const error = await reset();

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as Error).message).toBe('The sign-in service did not answer. Try again.');
    expect(zitadel.twoStepResets).toHaveLength(1);
    expect(auditActions(record)).toEqual(['users.two_step_reset_requested']);
  });

  it('answers 409 identity_refused when ZITADEL refuses a remove', async () => {
    addTarget();
    zitadel.failNextReset = new ZitadelHttpError('/RemoveU2F', 400, 'failed precondition');
    const error = await reset();
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'identity_refused' });
  });

  it.each([401, 403, 429])(
    'answers 503, not a refusal, when ZITADEL answers %i, and logs only the path, status and code',
    async (status) => {
      addTarget();
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      zitadel.failNextReset = new ZitadelHttpError(
        '/zitadel.user.v2.UserService/RemoveU2F',
        status,
        'permission_denied secret detail',
        'permission_denied',
      );

      const error = await reset();

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines).toEqual([
        `ZITADEL /zitadel.user.v2.UserService/RemoveU2F answered ${status} (permission_denied)`,
      ]);
    },
  );

  it('signs the person out of every workspace and portal session (PROD-U37)', async () => {
    const zitadelUserId = addTarget();
    expect(await reset()).toBeNull();
    expect(signOuts.signedOut).toEqual([zitadelUserId]);
  });

  it('ends the active session after ZITADEL removes the factors, before the result audit and with no transaction open', async () => {
    const zitadelUserId = addTarget();
    const openDuringSignOut: number[] = [];
    const real = signOuts.signOutEverywhere.bind(signOuts);
    vi.spyOn(signOuts, 'signOutEverywhere').mockImplementation(async (id: string) => {
      openDuringSignOut.push(db.open);
      await real(id);
    });
    const record = vi.spyOn(audit, 'record');
    const resetFactors = vi.spyOn(zitadel, 'resetSecondFactors');

    expect(await reset()).toBeNull();

    expect(signOuts.signedOut).toEqual([zitadelUserId]);
    expect(openDuringSignOut).toEqual([0]);
    expect(resetFactors.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(signOuts.signOutEverywhere).mock.invocationCallOrder[0]!,
    );
    expect(vi.mocked(signOuts.signOutEverywhere).mock.invocationCallOrder[0]).toBeLessThan(
      record.mock.invocationCallOrder[1]!,
    );
  });

  it('signs nobody out when the reset is refused before ZITADEL is changed', async () => {
    addTarget({ methods: ['AUTHENTICATION_METHOD_TYPE_PASSKEY'] });
    expect(await reset()).toBeInstanceOf(ConflictException);
    expect(signOuts.signedOut).toEqual([]);
  });

  it('still signs the person out when a ZITADEL remove fails partway', async () => {
    const zitadelUserId = addTarget();
    zitadel.failNextReset = new ZitadelHttpError('/RemoveU2F', 503, 'internal detail of zitadel');
    expect(await reset()).toBeInstanceOf(ServiceUnavailableException);
    expect(signOuts.signedOut).toEqual([zitadelUserId]);
  });

  it('answers 503 when the sessions cannot be ended, and a retry ends them', async () => {
    const zitadelUserId = addTarget();
    signOuts.failNext = new Error('Command timed out');

    const error = await reset();

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as Error).message).toBe(
      'Their two-step sign-in was reset, but their open sessions could not be ended. Try again.',
    );
    expect(zitadel.twoStepResets).toEqual([zitadelUserId]);
    expect(await reset()).toBeNull();
    expect(signOuts.signedOut).toEqual([zitadelUserId]);
  });

  it('records what was removed when the app sessions cannot be ended', async () => {
    addTarget();
    const record = vi.spyOn(audit, 'record');
    signOuts.failNext = new Error('Command timed out');

    expect(await reset()).toBeInstanceOf(ServiceUnavailableException);

    expect(record).toHaveBeenNthCalledWith(2, expect.anything(), {
      action: 'users.two_step_reset_incomplete',
      entityType: 'users',
      entityId: TARGET,
      after: { ...ENROLLED, appSessionsEnded: false },
    });
  });

  it('records what was removed when ZITADEL fails after removing factors, with its usual answer', async () => {
    const zitadelUserId = addTarget();
    const record = vi.spyOn(audit, 'record');
    const removedBeforeFailure = { ...ENROLLED, sessionsEnded: 0 };
    zitadel.failNextReset = new SecondFactorsResetIncomplete(
      removedBeforeFailure,
      new ZitadelHttpError('/zitadel.session.v2.SessionService/ListSessions', 503, 'detail'),
    );

    const error = await reset();

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as Error).message).toBe('The sign-in service did not answer. Try again.');
    expect(auditActions(record)).toEqual([
      'users.two_step_reset_requested',
      'users.two_step_reset_incomplete',
    ]);
    expect(record).toHaveBeenNthCalledWith(2, expect.anything(), {
      action: 'users.two_step_reset_incomplete',
      entityType: 'users',
      entityId: TARGET,
      after: { ...removedBeforeFailure, appSessionsEnded: true },
    });
    expect(signOuts.signedOut).toEqual([zitadelUserId]);
  });

  it('reports canResetTwoStep in the summary only for a company-wide grant', async () => {
    const yes = await asAdmin(['admin.users.read', 'admin.roles.write'], () =>
      controller.summary(),
    );
    expect(yes.canResetTwoStep).toBe(true);
    const no = await asAdmin(['admin.users.read'], () => controller.summary());
    expect(no.canResetTwoStep).toBe(false);
  });
});

describe('POST /v1/admin/users/invite permissions', () => {
  it('refuses 403 no_permission when the invite grants a role and the caller lacks admin.roles.write', async () => {
    const error = await asAdmin(['admin.users.invite'], () =>
      controller.invite({ ...NEW_USER, roles: ['finance'] }),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getStatus()).toBe(403);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ reason: 'no_permission' });
    // Refused before anything reached ZITADEL or the mirror.
    expect(zitadel.createCalls).toBe(0);
    expect(store.users).toHaveLength(0);
  });

  it('lets a caller with both permissions invite with a role', async () => {
    const { userId } = await asAdmin(['admin.users.invite', 'admin.roles.write'], () =>
      controller.invite({ ...NEW_USER, roles: ['finance'] }),
    );

    expect(store.roles.get(userId)).toEqual(['finance']);
    expect(authz.invalidations).toBe(1);
  });

  it('lets a caller with only admin.users.invite invite without any role', async () => {
    const { userId } = await asAdmin(['admin.users.invite'], () =>
      controller.invite({ ...NEW_USER, roles: [] }),
    );

    expect(store.users.map((u) => u.id)).toEqual([userId]);
    expect(store.roles.get(userId) ?? []).toEqual([]);
  });
});

describe('POST /v1/admin/users/invite with a department and level (F1-Q50)', () => {
  const SALES = '00000000-0000-4000-8000-0000000005a1';
  const OTHER_ENTITY = '00000000-0000-4000-8000-0000000000bb';
  const BOTH: Permission[] = ['admin.users.invite', 'admin.roles.write'];

  const department = (
    over: Partial<{
      organizationId: string;
      status: 'active' | 'retired';
      headUserId: string | null;
    }> = {},
  ) =>
    store.departments.set(SALES, {
      tenantId: TENANT,
      organizationId: STAFF_ORG,
      name: 'Sales',
      status: 'active',
      headUserId: null,
      ...over,
    });

  const membershipOf = (userId: string) => store.memberships.find((m) => m.userId === userId);

  it('places the new person in the department at the chosen level on their default-entity membership', async () => {
    department();
    const { userId } = await asAdmin(BOTH, () =>
      controller.invite({ ...NEW_USER, roles: [], departmentId: SALES, level: 'manager' }),
    );

    expect(membershipOf(userId)).toMatchObject({
      organizationId: STAFF_ORG,
      departmentId: SALES,
      level: 'manager',
    });
    expect(authz.invalidations).toBe(1);
  });

  it('accepts a department alone, at level staff', async () => {
    department();
    const { userId } = await asAdmin(BOTH, () =>
      controller.invite({ ...NEW_USER, roles: [], departmentId: SALES }),
    );
    expect(membershipOf(userId)).toMatchObject({ departmentId: SALES, level: 'staff' });
  });

  it('refuses 403 a department without admin.roles.write, before ZITADEL or the mirror', async () => {
    department();
    const error = await asAdmin(['admin.users.invite'], () =>
      controller.invite({ ...NEW_USER, roles: [], departmentId: SALES }),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(zitadel.createCalls).toBe(0);
    expect(store.users).toHaveLength(0);
  });

  it('needs no extra grant for level staff without a department, and places nobody', async () => {
    const { userId } = await asAdmin(['admin.users.invite'], () =>
      controller.invite({ ...NEW_USER, roles: [], level: 'staff' }),
    );
    expect(membershipOf(userId)).toMatchObject({ departmentId: null });
    expect(membershipOf(userId)).not.toHaveProperty('level');
  });

  it('refuses a head without a department', async () => {
    const error = await asAdmin(BOTH, () =>
      controller.invite({ ...NEW_USER, roles: [], level: 'head' }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['in another legal entity', { organizationId: OTHER_ENTITY }],
    ['retired', { status: 'retired' as const }],
  ])('refuses a department %s', async (_label, over) => {
    department(over);
    const error = await asAdmin(BOTH, () =>
      controller.invite({ ...NEW_USER, roles: [], departmentId: SALES }),
    ).catch((e: unknown) => e);
    expect((error as { getStatus?: () => number }).getStatus?.()).toBe(422);
  });

  /** The department is valid when checked before ZITADEL and retired when checked again at the membership write. */
  const retiredOnRecheck = () => {
    const real = store.departmentForPlacement.bind(store);
    let reads = 0;
    vi.spyOn(store, 'departmentForPlacement').mockImplementation(((
      ...args: Parameters<typeof real>
    ) =>
      real(...args).then((found) => {
        reads += 1;
        return reads === 1 || !found ? found : { ...found, status: 'retired' as const };
      })) as typeof real);
  };

  /** Nothing reached ZITADEL: no identity, no grants, no invite mail. */
  const expectZitadelUntouched = () => {
    expect(zitadel.createCalls).toBe(0);
    expect(zitadel.grants.size).toBe(0);
    expect(zitadel.inviteCodes).toEqual([]);
    expect(store.users).toHaveLength(0);
  };

  it.each([
    ['in another legal entity', { organizationId: OTHER_ENTITY }, 422],
    ['retired', { status: 'retired' as const }, 422],
    ['that already has a head', { headUserId: '00000000-0000-4000-9000-0000000009aa' }, 409],
  ])(
    'refuses a department %s before ZITADEL creates, grants or invites anyone',
    async (_label, over, status) => {
      department(over);
      const error = await asAdmin(BOTH, () =>
        controller.invite({ ...NEW_USER, roles: ['sales'], departmentId: SALES, level: 'head' }),
      ).catch((e: unknown) => e);

      expect((error as { getStatus?: () => number }).getStatus?.()).toBe(status);
      expectZitadelUntouched();
    },
  );

  it('refuses a head without a department before ZITADEL', async () => {
    const error = await asAdmin(BOTH, () =>
      controller.invite({ ...NEW_USER, roles: ['sales'], level: 'head' }),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BadRequestException);
    expectZitadelUntouched();
  });

  it('never deletes the identity or strips grants when the placement fails after ZITADEL was written; the person is denied in BOS (round 3)', async () => {
    department();
    retiredOnRecheck();

    const error = await asAdmin(BOTH, () =>
      controller.invite({ ...NEW_USER, roles: ['sales'], departmentId: SALES }),
    ).catch((e: unknown) => e);

    expect((error as { getStatus?: () => number }).getStatus?.()).toBe(422);
    expect(zitadel.createCalls).toBe(1);
    expect(zitadel.users.has('z-created-1')).toBe(true);
    // No compensation in ZITADEL: the grant stays; BOS holds the person closed and flagged.
    expect(zitadel.grants.get('z-created-1')).toEqual(['sales']);
    expect(store.users).toHaveLength(1);
    expect(store.users[0]).toMatchObject({
      zitadelUserId: 'z-created-1',
      identityReviewRequired: true,
    });
    expect(store.users[0]!.status).not.toBe('active');
  });

  it('keeps an identity it did not create (an earlier open invite), strips nothing when the placement fails late, and denies the person (round 3)', async () => {
    department();
    zitadel.users.set('z-open', {
      id: 'z-open',
      orgId: STAFF_ZORG,
      email: NEW_USER.email,
      displayName: 'Open invite',
      status: 'invited',
      createdAt: null,
    });
    retiredOnRecheck();

    const error = await asAdmin(BOTH, () =>
      controller.invite({ ...NEW_USER, roles: ['sales'], departmentId: SALES }),
    ).catch((e: unknown) => e);

    expect((error as { getStatus?: () => number }).getStatus?.()).toBe(422);
    expect(zitadel.users.has('z-open')).toBe(true);
    expect(zitadel.grants.get('z-open')).toEqual(['sales']);
    expect(store.users[0]).toMatchObject({ zitadelUserId: 'z-open', identityReviewRequired: true });
    expect(store.users[0]!.status).not.toBe('active');
  });

  it('refuses an unknown department, and a malformed one with 400', async () => {
    const unknown = await asAdmin(BOTH, () =>
      controller.invite({
        ...NEW_USER,
        roles: [],
        departmentId: '00000000-0000-4000-8000-0000000005ff',
      }),
    ).catch((e: unknown) => e);
    expect((unknown as { getStatus?: () => number }).getStatus?.()).toBe(422);

    const malformed = await asAdmin(BOTH, () =>
      controller.invite({ ...NEW_USER, roles: [], departmentId: 'sales' }),
    ).catch((e: unknown) => e);
    expect(malformed).toBeInstanceOf(BadRequestException);
  });

  it('keeps an existing head: a second head is refused with 409', async () => {
    department({ headUserId: ADMIN });
    const error = await asAdmin(BOTH, () =>
      controller.invite({ ...NEW_USER, roles: [], departmentId: SALES, level: 'head' }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'department_has_head',
    });
  });
});

describe('POST /v1/admin/users/invite with a pasted email', () => {
  const both: Permission[] = ['admin.users.invite', 'admin.roles.write'];

  it('trims the whitespace around the email before it creates the ZITADEL user and the row', async () => {
    const { userId } = await asAdmin(both, () =>
      controller.invite({ ...NEW_USER, email: `  ${NEW_USER.email} \n`, roles: ['finance'] }),
    );

    expect([...zitadel.users.values()].map((u) => u.email)).toEqual([NEW_USER.email]);
    expect(store.users).toEqual([expect.objectContaining({ id: userId, email: NEW_USER.email })]);
  });

  it('finds the open invite of the same address when the email is padded', async () => {
    zitadel.users.set('z-open', {
      id: 'z-open',
      orgId: STAFF_ZORG,
      email: NEW_USER.email,
      displayName: 'Asha Rai',
      status: 'invited',
      createdAt: null,
    });

    await asAdmin(both, () =>
      controller.invite({ ...NEW_USER, email: ` ${NEW_USER.email} `, roles: ['finance'] }),
    );

    expect(zitadel.users.size).toBe(1);
    expect(store.users).toEqual([
      expect.objectContaining({ zitadelUserId: 'z-open', email: NEW_USER.email }),
    ]);
  });

  it('still refuses an email with a space inside', async () => {
    await expect(
      asAdmin(both, () =>
        controller.invite({ ...NEW_USER, email: 'asha @techrida.test', roles: [] }),
      ),
    ).rejects.toThrow('Invalid invite: email');
    expect(zitadel.createCalls).toBe(0);
  });
});

describe('inviting again after a half-finished invite', () => {
  const both: Permission[] = ['admin.users.invite', 'admin.roles.write'];

  it('keeps the grants of an open invite when someone without admin.roles.write invites the address again', async () => {
    zitadel.users.set('z-open', {
      id: 'z-open',
      orgId: STAFF_ZORG,
      email: NEW_USER.email,
      displayName: 'Asha Rai',
      // ZITADEL v4.20.8 reports a new v2 user active before they accept.
      status: 'active',
      createdAt: null,
    });
    zitadel.grants.set('z-open', ['finance']);
    zitadel.grantOrgs.set('z-open', STAFF_ZORG);

    await asAdmin(['admin.users.invite'], () => controller.invite({ ...NEW_USER, roles: [] }));

    expect(zitadel.users.size).toBe(1);
    expect(zitadel.grants.get('z-open')).toEqual(['finance']);
  });

  it('flags the ZITADEL user created by the failed attempt; a retry reuses it and the flag keeps the person closed (round 3)', async () => {
    zitadel.failSetGrantsOnce = true;
    await expect(
      asAdmin(both, () => controller.invite({ ...NEW_USER, roles: ['finance'] })),
    ).rejects.toThrow('ZITADEL 503 during setGrants');
    // ZITADEL has the user; BOS holds a closed, flagged, role-less row for it; nothing was undone.
    expect(zitadel.users.size).toBe(1);
    expect(store.users).toHaveLength(1);
    expect(store.users[0]).toMatchObject({ identityReviewRequired: true });
    expect(store.users[0]!.status).not.toBe('active');
    expect(store.roles.get(store.users[0]!.id) ?? []).toEqual([]);

    // A second user ahead of the first in the org, so the lookup has to page past it.
    const [created] = [...zitadel.users.values()];
    // The failed invite deactivated the new identity (best effort); an admin reopens it as an open invite in the console.
    expect(created).toMatchObject({ status: 'inactive' });
    created!.status = 'invited';
    zitadel.users.clear();
    zitadel.users.set('z-other', {
      id: 'z-other',
      orgId: STAFF_ZORG,
      email: 'other@techrida.test',
      displayName: 'Other',
      status: 'active',
      createdAt: null,
    });
    zitadel.users.set(created!.id, created!);

    const { userId } = await asAdmin(both, () =>
      controller.invite({ ...NEW_USER, roles: ['finance'] }),
    );

    expect(zitadel.users.size).toBe(2); // no second ZITADEL user for the same email
    expect(store.users).toHaveLength(1);
    expect(store.users[0]).toMatchObject({
      id: userId,
      zitadelUserId: created!.id,
      email: NEW_USER.email,
      identityReviewRequired: true,
    });
    // The retry finished the steps, but only an admin's resolve clears the flag: the person stays closed.
    expect(store.users[0]!.status).not.toBe('active');
    expect(zitadel.grants.get(created!.id)).toEqual(['finance']);
    expect(zitadel.inviteCodes).toContain(created!.id);
  });

  it('still refuses with 409 when the email belongs to an active user', async () => {
    zitadel.users.set('z-active', {
      id: 'z-active',
      orgId: STAFF_ZORG,
      email: NEW_USER.email,
      displayName: 'Asha Rai',
      status: 'active',
      createdAt: null,
    });
    zitadel.enrolled.add('z-active');

    await expect(
      asAdmin(both, () => controller.invite({ ...NEW_USER, roles: ['founder'] })),
    ).rejects.toBeInstanceOf(ConflictException);
    // The existing user's grants were not touched.
    expect(zitadel.grants.has('z-active')).toBe(false);
    expect(store.users).toHaveLength(0);
  });

  it('keeps the grants and denies the person when reusing an open invite and phase C fails while still invited; no setGrants replay (round 3)', async () => {
    zitadel.users.set('z-open', {
      id: 'z-open',
      orgId: STAFF_ZORG,
      email: NEW_USER.email,
      displayName: 'Asha Rai',
      status: 'invited',
      createdAt: null,
    });
    zitadel.grants.set('z-open', ['accountant']);
    vi.spyOn(store, 'insertUser').mockRejectedValueOnce(new Error('db write failed'));

    await expect(
      asAdmin(both, () => controller.invite({ ...NEW_USER, roles: ['finance'] })),
    ).rejects.toThrow('db write failed');

    // Nothing is replayed into ZITADEL; the person is flagged and cannot be opened by a sync or a sign-in.
    expect(zitadel.grants.get('z-open')).toEqual(['finance']);
    const row = store.users.find((u) => u.zitadelUserId === 'z-open');
    expect(row).toMatchObject({ identityReviewRequired: true });
    expect(row!.status).not.toBe('active');
  });

  it('denies the person and replays no grants when the person finishes sign-up before phase C fails (round 3)', async () => {
    zitadel.users.set('z-open', {
      id: 'z-open',
      orgId: STAFF_ZORG,
      email: NEW_USER.email,
      displayName: 'Asha Rai',
      status: 'invited',
      createdAt: null,
    });
    zitadel.grants.set('z-open', ['accountant']);
    const realSend = zitadel.sendInviteCode.bind(zitadel);
    vi.spyOn(zitadel, 'sendInviteCode').mockImplementationOnce(async (id: string) => {
      await realSend(id);
      // Person accepts invite and becomes active in both ZITADEL and the mirror before phase (C).
      Object.assign(zitadel.users.get(id)!, { status: 'active' });
      store.users.push({
        id: '00000000-0000-4000-9000-000000000777',
        tenantId: TENANT,
        idpOrgId: STAFF_IDP,
        zitadelUserId: id,
        email: NEW_USER.email,
        displayName: 'Asha Rai',
        status: 'active',
      });
    });

    await expect(
      asAdmin(both, () => controller.invite({ ...NEW_USER, roles: ['finance'] })),
    ).rejects.toBeInstanceOf(ConflictException);

    // No compensation: the grant stays in ZITADEL, but BOS now denies the person until an admin resolves the flag.
    expect(zitadel.grants.get('z-open')).toEqual(['finance']);
    const row = store.users.find((u) => u.zitadelUserId === 'z-open');
    expect(row).toMatchObject({ identityReviewRequired: true });
    expect(row!.status).not.toBe('active');
  });

  it('a re-invite whose person accepted an earlier invite just before the marker answers 409 and changes nothing', async () => {
    zitadel.users.set('z-open', {
      id: 'z-open',
      orgId: STAFF_ZORG,
      email: NEW_USER.email,
      displayName: 'Asha Rai',
      status: 'invited',
      createdAt: null,
    });
    zitadel.grants.set('z-open', ['accountant']);
    const markInvitePending = store.markInvitePending.bind(store);
    vi.spyOn(store, 'markInvitePending').mockImplementationOnce(async (id: string) => {
      await markInvitePending(id);
      store.users.push({
        id: randomUUID(),
        tenantId: TENANT,
        idpOrgId: STAFF_IDP,
        zitadelUserId: id,
        email: NEW_USER.email,
        displayName: 'Asha Rai',
        status: 'active',
      });
    });

    await expect(
      asAdmin(both, () => controller.invite({ ...NEW_USER, roles: ['finance'] })),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(zitadel.grants.get('z-open')).toEqual(['accountant']);
    const row = store.users.find((u) => u.zitadelUserId === 'z-open');
    expect(row).toMatchObject({ status: 'active' });
    expect(row!.identityReviewRequired).not.toBe(true);
    expect(signOuts.signedOut).toEqual([]);
    expect(await store.isInvitePending('z-open')).toBe(false);
  });
});

describe('role writes re-check the current roles of the caller (U20b-Q3)', () => {
  const TARGET = '00000000-0000-4000-9000-000000000201';

  beforeEach(() => {
    store.users.push({
      id: TARGET,
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
      zitadelUserId: 'z-target',
      email: 'target@techrida.test',
      displayName: 'Target',
      status: 'active',
    });
    store.roles.set(TARGET, ['sales']);
  });

  /** The token still says admin.roles.write, but the mirror no longer holds the Founder role: the role cache
   * (fed the mirror's roles) then returns no grants. Old code trusted the token and wrote the roles. */
  const formerFounder = () => {
    liveStore.roles.set(ADMIN, []);
    liveAdminGrants = new Map();
  };

  it('refuses 403 a former Founder re-granting Founder with an old token (old code: 204)', async () => {
    const error = await asAdmin(['admin.roles.write'], () => {
      formerFounder();
      return controller.setRoles(TARGET, { roles: ['founder'] });
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(store.roles.get(TARGET)).toEqual(['sales']);
  });

  it('refuses 403 a former Founder inviting someone with a role with an old token', async () => {
    const error = await asAdmin(['admin.users.invite', 'admin.roles.write'], () => {
      formerFounder();
      return controller.invite({ ...NEW_USER, roles: ['founder'] });
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(zitadel.createCalls).toBe(0);
    expect(store.users).toHaveLength(1);
  });

  it('still lets a current Founder set roles', async () => {
    await asAdmin(['admin.roles.write'], () => controller.setRoles(TARGET, { roles: ['finance'] }));
    expect(store.roles.get(TARGET)).toEqual(['finance']);
  });

  it('refuses an admin who was disabled after the token was issued', async () => {
    liveStore.users[0] = { ...liveStore.users[0]!, status: 'inactive' };
    const error = await asAdmin(['admin.roles.write'], () =>
      controller.setRoles(TARGET, { roles: ['finance'] }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(store.roles.get(TARGET)).toEqual(['sales']);
  });
});

describe('PUT /v1/admin/users/:id/roles last-Founder guard', () => {
  const FOUNDER_ONE = '00000000-0000-4000-9000-000000000101';
  const FOUNDER_TWO = '00000000-0000-4000-9000-000000000102';
  const INVITED_FOUNDER = '00000000-0000-4000-9000-000000000103';

  /** A membership in `organizationId`; `roleKeys` null means every role the user holds. */
  const joinEntity = (
    userId: string,
    organizationId = STAFF_ORG,
    roleKeys: string[] | null = null,
  ) =>
    store.memberships.push({
      tenantId: TENANT,
      userId,
      organizationId,
      isDefault: organizationId === STAFF_ORG,
      roleKeys,
      departmentId: null,
    });

  beforeEach(() => {
    store.users.push({
      id: FOUNDER_ONE,
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
      zitadelUserId: 'z-founder-1',
      email: 'kiran@techrida.test',
      displayName: 'Kiran Thapa',
      status: 'active',
    });
    store.roles.set(FOUNDER_ONE, ['founder']);
    joinEntity(FOUNDER_ONE);
  });

  it('refuses any role edit of the only active Founder, also one that keeps Founder, before ZITADEL (round 4)', async () => {
    const error = await asAdmin(['admin.roles.write'], () =>
      controller.setRoles(FOUNDER_ONE, { roles: ['founder', 'finance'] }),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'last_founder',
      message: 'Kiran Thapa is the only Founder of Techrida Nepal. Add another Founder first.',
    });
    expect(zitadel.grants.has('z-founder-1')).toBe(false);
    expect(store.users.find((u) => u.id === FOUNDER_ONE)?.identityReviewRequired).toBeFalsy();
    expect(store.roles.get(FOUNDER_ONE)).toEqual(['founder']);
  });

  it('refuses removing Founder from the only active Founder and does not touch ZITADEL', async () => {
    // An invited (not yet active) second Founder does not satisfy the guard.
    store.users.push({
      id: INVITED_FOUNDER,
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
      zitadelUserId: 'z-founder-invited',
      email: 'pending@techrida.test',
      displayName: 'Pending Founder',
      status: 'invited',
    });
    store.roles.set(INVITED_FOUNDER, ['founder']);
    joinEntity(INVITED_FOUNDER);

    let caught: unknown;
    try {
      await asAdmin(['admin.roles.write'], () =>
        controller.setRoles(FOUNDER_ONE, { roles: ['management'] }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConflictException);
    expect((caught as ConflictException).getResponse()).toEqual({
      code: 'last_founder',
      message: 'Kiran Thapa is the only Founder of Techrida Nepal. Add another Founder first.',
    });
    expect(zitadel.grants.has('z-founder-1')).toBe(false);
    expect(store.roles.get(FOUNDER_ONE)).toEqual(['founder']);
  });

  it('allows removing Founder once another active Founder exists', async () => {
    store.users.push({
      id: FOUNDER_TWO,
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
      zitadelUserId: 'z-founder-2',
      email: 'sita@techrida.test',
      displayName: 'Sita Shrestha',
      status: 'active',
    });
    store.roles.set(FOUNDER_TWO, ['founder']);
    joinEntity(FOUNDER_TWO);

    await asAdmin(['admin.roles.write'], () =>
      controller.setRoles(FOUNDER_ONE, { roles: ['management'] }),
    );
    expect(zitadel.grants.get('z-founder-1')).toEqual(['management']);
    expect(store.roles.get(FOUNDER_ONE)).toEqual(['management']);
    expect(authz.invalidations).toBe(1);
  });

  it.each([null, '   '])(
    'names a Founder without a display name (%j) "This person", never the email',
    async (displayName) => {
      store.users[0]!.displayName = displayName;
      let caught: unknown;
      try {
        await asAdmin(['admin.roles.write'], () =>
          controller.setRoles(FOUNDER_ONE, { roles: ['management'] }),
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ConflictException);
      const body = (caught as ConflictException).getResponse() as { message: string };
      expect(body.message).toBe(
        'This person is the only Founder of Techrida Nepal. Add another Founder first.',
      );
      expect(body.message).not.toContain('kiran@techrida.test');
    },
  );

  describe('per legal entity', () => {
    const ENTITY_B = '00000000-0000-4000-8000-0000000000bb';

    const addFounder = (id: string, status: 'active' | 'inactive' = 'active') => {
      store.users.push({
        id,
        tenantId: TENANT,
        idpOrgId: STAFF_IDP,
        zitadelUserId: `z-${id}`,
        email: `${id}@techrida.test`,
        displayName: 'Sita Shrestha',
        status,
      });
      store.roles.set(id, ['founder']);
    };

    const removeFounder = async (): Promise<unknown> => {
      try {
        await asAdmin(['admin.roles.write'], () =>
          controller.setRoles(FOUNDER_ONE, { roles: ['management'] }),
        );
        return null;
      } catch (error) {
        return error;
      }
    };

    beforeEach(() => {
      store.entityNames.set(ENTITY_B, 'Techrida India');
      // Kiran is a Founder in both entities; Sita only in the default one.
      joinEntity(FOUNDER_ONE, ENTITY_B);
      addFounder(FOUNDER_TWO);
      joinEntity(FOUNDER_TWO);
    });

    it("refuses removing entity B's only Founder while entity A still has Founders", async () => {
      const caught = await removeFounder();
      expect(caught).toBeInstanceOf(ConflictException);
      expect((caught as ConflictException).getResponse()).toEqual({
        code: 'last_founder',
        message: 'Kiran Thapa is the only Founder of Techrida India. Add another Founder first.',
      });
      expect(zitadel.grants.has('z-founder-1')).toBe(false);
      expect(store.roles.get(FOUNDER_ONE)).toEqual(['founder']);
    });

    it('does not count a Founder whose entity B membership narrows role_keys to other roles', async () => {
      joinEntity(FOUNDER_TWO, ENTITY_B, ['sales']);
      expect(await removeFounder()).toBeInstanceOf(ConflictException);
      expect(store.roles.get(FOUNDER_ONE)).toEqual(['founder']);
    });

    it('does not count a deactivated Founder in entity B', async () => {
      addFounder(INVITED_FOUNDER, 'inactive');
      joinEntity(INVITED_FOUNDER, ENTITY_B);
      expect(await removeFounder()).toBeInstanceOf(ConflictException);
    });

    it('allows the removal once entity B has another effective Founder', async () => {
      // role_keys that include founder count the same as NULL (every role).
      joinEntity(FOUNDER_TWO, ENTITY_B, ['founder', 'sales']);
      expect(await removeFounder()).toBeNull();
      expect(zitadel.grants.get('z-founder-1')).toEqual(['management']);
      expect(store.roles.get(FOUNDER_ONE)).toEqual(['management']);
    });
  });
});

describe('POST /v1/admin/users/:id/deactivate, /reactivate, /lock and /unlock (F1-Q5, F1-Q4)', () => {
  const STAFF = '00000000-0000-4000-9000-000000000201';
  const SECOND_FOUNDER = '00000000-0000-4000-9000-000000000202';

  const addUser = (
    id: string,
    over: Partial<{
      status: 'active' | 'invited' | 'inactive';
      idpOrgId: string;
      roles: RoleKey[];
      lockReason: 'failed_sign_ins' | 'admin';
    }> = {},
  ) => {
    store.users.push({
      id,
      tenantId: TENANT,
      idpOrgId: over.idpOrgId ?? STAFF_IDP,
      zitadelUserId: `z-${id}`,
      email: `${id.slice(-3)}@techrida.test`,
      displayName: 'Mina Gurung',
      status: over.status ?? 'active',
      lockReason: over.lockReason ?? null,
      lockedUntil:
        over.lockReason === 'failed_sign_ins' ? new Date(Date.now() + 60_000).toISOString() : null,
    });
    store.roles.set(id, over.roles ?? ['sales']);
    store.memberships.push({
      tenantId: TENANT,
      userId: id,
      organizationId: STAFF_ORG,
      isDefault: true,
      roleKeys: null,
      departmentId: null,
    });
    zitadel.users.set(`z-${id}`, {
      id: `z-${id}`,
      orgId: STAFF_ZORG,
      email: null,
      displayName: 'Mina Gurung',
      status: over.status ?? 'active',
      locked: over.lockReason !== undefined,
      createdAt: null,
    });
    // Anyone past the invite has signed in at some point, so ZITADEL lists a sign-in method for them.
    if ((over.status ?? 'active') !== 'invited') zitadel.enrolled.add(`z-${id}`);
  };

  const act = (
    action: 'deactivate' | 'reactivate' | 'lock' | 'unlock',
    id: string,
    permissions: Permission[] = ['admin.roles.write'],
  ) =>
    asAdmin(permissions, () => controller[action](id)).then(
      () => null,
      (e: unknown) => e,
    );

  it('deactivates an active user in ZITADEL first, then the mirror, bumping authz and invalidating the cache', async () => {
    addUser(STAFF);
    const record = vi.spyOn(audit, 'record');

    expect(await act('deactivate', STAFF)).toBeNull();

    expect(zitadel.statusCalls).toEqual([`deactivate:z-${STAFF}`]);
    expect(store.users.find((u) => u.id === STAFF)?.status).toBe('inactive');
    expect(store.authzBumps).toBe(1);
    expect(authz.invalidations).toBe(1);
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.deactivated',
      entityType: 'users',
      entityId: STAFF,
      before: { status: 'active', lockReason: null },
      after: { status: 'inactive', lockReason: null },
    });
  });

  it('locks an active user in ZITADEL and stores an admin lock with no end, audited', async () => {
    addUser(STAFF);
    const record = vi.spyOn(audit, 'record');

    expect(await act('lock', STAFF)).toBeNull();

    expect(zitadel.statusCalls).toEqual([`lock:z-${STAFF}`]);
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
      lockedUntil: null,
    });
    expect(store.authzBumps).toBe(1);
    expect(authz.invalidations).toBe(1);
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.locked',
      entityType: 'users',
      entityId: STAFF,
      before: { status: 'active', lockReason: null },
      after: { status: 'inactive', lockReason: 'admin' },
    });
  });

  it('calls ZITADEL outside any transaction before writing the admin lock, and compensates on DB failure (FU1)', async () => {
    addUser(STAFF);
    let openWhenZitadelLocked: number | undefined;
    let storedWhenZitadelLocked: unknown;
    const lockUser = zitadel.lockUser.bind(zitadel);
    vi.spyOn(zitadel, 'lockUser').mockImplementation((id: string) => {
      openWhenZitadelLocked = db.open;
      storedWhenZitadelLocked = store.users.find((u) => u.id === STAFF)?.lockReason;
      return lockUser(id);
    });

    expect(await act('lock', STAFF)).toBeNull();
    expect(openWhenZitadelLocked).toBe(0);
    expect(storedWhenZitadelLocked).toBeNull();
    expect(store.users.find((u) => u.id === STAFF)?.lockReason).toBe('admin');

    // When Phase (C) fails after ZITADEL unlocked, compensation locks ZITADEL again.
    vi.spyOn(store, 'updateUser').mockRejectedValueOnce(new Error('db write failed'));
    const error = await act('unlock', STAFF);
    expect(error).toBeInstanceOf(Error);
    expect(zitadel.statusCalls).toEqual([
      `lock:z-${STAFF}`,
      `unlock:z-${STAFF}`,
      `lock:z-${STAFF}`,
    ]);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: true });
  });

  it.each(['admin', 'failed_sign_ins'] as const)(
    'unlocks a user under a %s lock before it ends, clearing the lock, audited',
    async (reason) => {
      addUser(STAFF, { status: 'inactive', lockReason: reason });
      const record = vi.spyOn(audit, 'record');

      expect(await act('unlock', STAFF)).toBeNull();

      expect(zitadel.statusCalls).toEqual([`unlock:z-${STAFF}`]);
      expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
        status: 'active',
        lockReason: null,
        lockedUntil: null,
      });
      expect(record).toHaveBeenCalledWith(expect.anything(), {
        action: 'users.unlocked',
        entityType: 'users',
        entityId: STAFF,
        before: { status: 'inactive', lockReason: reason },
        after: { status: 'active', lockReason: null },
      });
    },
  );

  it('skips lockUser when locking a failed_sign_ins user ZITADEL already holds locked (real v4.20.1 refuses re-locking, FU1 item 3)', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'failed_sign_ins' });
    const record = vi.spyOn(audit, 'record');

    expect(await act('lock', STAFF)).toBeNull();

    // ZITADEL already held them locked, so lockUser was skipped (otherwise v4.20.1 throws 400 -> 409).
    expect(zitadel.statusCalls).toEqual([]);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: true });
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
      lockedUntil: null,
    });
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.locked',
      entityType: 'users',
      entityId: STAFF,
      before: { status: 'inactive', lockReason: 'failed_sign_ins' },
      after: { status: 'inactive', lockReason: 'admin' },
    });
  });

  it('calls lockUser when locking a failed_sign_ins user ZITADEL already unlocked (lock-expiry race) and survives a stale sync (FU1 item 3)', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'failed_sign_ins' });
    // Simulate a lock-expiry worker having already unlocked the user in ZITADEL before the admin clicks Lock.
    Object.assign(zitadel.users.get(`z-${STAFF}`)!, { status: 'active', locked: false });
    const staleUnlocked = { ...zitadel.users.get(`z-${STAFF}`)! };
    const record = vi.spyOn(audit, 'record');

    expect(await act('lock', STAFF)).toBeNull();

    expect(zitadel.statusCalls).toEqual([`lock:z-${STAFF}`]);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: true });
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
      lockedUntil: null,
    });
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.locked',
      entityType: 'users',
      entityId: STAFF,
      before: { status: 'inactive', lockReason: 'failed_sign_ins' },
      after: { status: 'inactive', lockReason: 'admin' },
    });

    // A UserMirror.syncUser pass whose first read saw ZITADEL unlocked re-reads behind the lock and sees it locked:
    // the admin lock is NOT wiped.
    const mirror = new UserMirror(
      fakeDb(),
      store,
      zitadel as unknown as ZitadelAdminClient,
      fakeQueue() as unknown as Queue<UsersSyncData>,
      new FakeSignOutMarks(),
    );
    const realGetUser = zitadel.getUser.bind(zitadel);
    let first = true;
    vi.spyOn(zitadel, 'getUser').mockImplementation((id: string) => {
      if (!first) return realGetUser(id);
      first = false;
      return Promise.resolve(staleUnlocked);
    });
    await mirror.syncUser(`z-${STAFF}`);
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
      lockedUntil: null,
    });
  });

  it('fails closed (no unlock compensation) when the DB write fails after re-locking a failed_sign_ins user (round 3)', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'failed_sign_ins' });
    Object.assign(zitadel.users.get(`z-${STAFF}`)!, { status: 'active', locked: false });
    vi.spyOn(store, 'updateUser').mockRejectedValueOnce(new Error('db write failed'));

    const error = await act('lock', STAFF);

    expect(error).toBeInstanceOf(Error);
    expect(zitadel.statusCalls[0]).toBe(`lock:z-${STAFF}`);
    expect(zitadel.statusCalls.some((c) => c.startsWith('unlock'))).toBe(false);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive' });
    // The person is denied in BOS: closed and flagged for an admin to resolve.
    const row = store.users.find((u) => u.id === STAFF)!;
    expect(row.identityReviewRequired).toBe(true);
    expect(row.status).not.toBe('active');
  });

  it('refuses to lock someone already under an admin lock', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'admin' });

    const error = await act('lock', STAFF);

    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'wrong_status' });
    expect(zitadel.statusCalls).toEqual([]);
  });

  it.each(['admin', 'failed_sign_ins'] as const)(
    'deactivates a person under a %s lock: unlock, then deactivate in ZITADEL, lock cleared, audited (P2-2)',
    async (reason) => {
      addUser(STAFF, { status: 'inactive', lockReason: reason });
      const record = vi.spyOn(audit, 'record');

      expect(await act('deactivate', STAFF)).toBeNull();

      expect(zitadel.statusCalls).toEqual([`unlock:z-${STAFF}`, `deactivate:z-${STAFF}`]);
      expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: false });
      expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
        status: 'inactive',
        lockReason: null,
        lockedUntil: null,
      });
      expect(record).toHaveBeenCalledWith(expect.anything(), {
        action: 'users.deactivated',
        entityType: 'users',
        entityId: STAFF,
        before: { status: 'inactive', lockReason: reason },
        after: { status: 'inactive', lockReason: null },
      });
    },
  );

  it('never reactivates a deactivated-from-locked user when phase C fails even if lock and re-deactivate would fail (FU1 round-2 B)', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'admin' });
    vi.spyOn(store, 'updateUser').mockRejectedValueOnce(new Error('db write failed'));
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const realDeactivate = zitadel.deactivateUser.bind(zitadel);
    let deactivateCalls = 0;
    vi.spyOn(zitadel, 'deactivateUser').mockImplementation((id: string) => {
      deactivateCalls += 1;
      if (deactivateCalls === 1) return realDeactivate(id);
      return Promise.reject(new Error('re-deactivate boom'));
    });
    const lockSpy = vi.spyOn(zitadel, 'lockUser').mockRejectedValue(new Error('relock boom'));

    const error = await act('deactivate', STAFF);

    expect(error).toBeInstanceOf(Error);
    // Must NEVER call reactivateUser (which could leave ZITADEL active when lock + re-deactivate both fail).
    expect(zitadel.statusCalls).toEqual([`unlock:z-${STAFF}`, `deactivate:z-${STAFF}`]);
    expect(lockSpy).toHaveBeenCalled(); // the one best-effort close; it failed, the row is the safe state
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: false });
    expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('reactivate'));
    const row = store.users.find((u) => u.id === STAFF)!;
    expect(row.identityReviewRequired).toBe(true);
    expect(row.status).not.toBe('active');
  });

  it('retries lockUser when deactivate fails after unlock in phase B so ZITADEL never ends active (FU1 round-2 B)', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'admin' });
    vi.spyOn(zitadel, 'deactivateUser').mockRejectedValueOnce(new Error('ZITADEL 503'));
    const realLock = zitadel.lockUser.bind(zitadel);
    let lockAttempts = 0;
    vi.spyOn(zitadel, 'lockUser').mockImplementation((id: string) => {
      lockAttempts += 1;
      if (lockAttempts < 3) return Promise.reject(new Error('transient relock 503'));
      return realLock(id);
    });

    const error = await act('deactivate', STAFF);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(lockAttempts).toBe(3);
    expect(zitadel.statusCalls).toEqual([`unlock:z-${STAFF}`, `lock:z-${STAFF}`]);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: true });
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
    });
  });

  it('closes ZITADEL again when sync copies an unlock before phase C fails via a revoked grant, falling back to deactivate if lock is refused (FU1 round-2 A)', async () => {
    // 1. Happy relock: unlock succeeds in phase B -> sync writes active/no lock -> actor's grant revoked -> phase C 403 -> lockUser closes ZITADEL.
    addUser(STAFF, { status: 'inactive', lockReason: 'admin' });
    const realUnlock = zitadel.unlockUser.bind(zitadel);
    vi.spyOn(zitadel, 'unlockUser').mockImplementationOnce(async (id: string) => {
      await realUnlock(id);
      const row = store.users.find((u) => u.id === STAFF)!;
      await store.updateUser({} as never, STAFF, {
        email: row.email,
        displayName: row.displayName,
        status: 'active',
        lock: null,
      });
      liveAdminGrants = new Map();
    });

    const firstError = await act('unlock', STAFF);

    expect(firstError).toBeInstanceOf(ForbiddenException);
    expect(zitadel.statusCalls).toEqual([`unlock:z-${STAFF}`, `lock:z-${STAFF}`]);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: true });

    // 2. Refused relock -> falls back to deactivateUser to fail closed.
    zitadel.statusCalls = [];
    vi.spyOn(zitadel, 'unlockUser').mockImplementationOnce(async (id: string) => {
      await realUnlock(id);
      const row = store.users.find((u) => u.id === STAFF)!;
      await store.updateUser({} as never, STAFF, {
        email: row.email,
        displayName: row.displayName,
        status: 'active',
        lock: null,
      });
      liveAdminGrants = new Map();
    });
    vi.spyOn(zitadel, 'lockUser').mockRejectedValueOnce(
      new ZitadelHttpError('/LockUser', 400, 'failed_precondition'),
    );
    // An admin resolved the flag the first failure set; reset the row back to locked so phase A plans an unlock.
    await store.clearIdentityReview({} as never, STAFF);
    const row = store.users.find((u) => u.id === STAFF)!;
    await store.updateUser({} as never, STAFF, {
      email: row.email,
      displayName: row.displayName,
      status: 'inactive',
      lock: { reason: 'admin', lockedAt: new Date(), until: null },
    });

    const secondError = await act('unlock', STAFF);

    expect(secondError).toBeInstanceOf(ForbiddenException);
    expect(zitadel.statusCalls).toEqual([`unlock:z-${STAFF}`, `deactivate:z-${STAFF}`]);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: false });
  });

  it('deactivates ZITADEL again when sync copies a reactivate before phase C fails via a revoked grant (FU1 round-2 A)', async () => {
    addUser(STAFF, { status: 'inactive' });
    const realReactivate = zitadel.reactivateUser.bind(zitadel);
    vi.spyOn(zitadel, 'reactivateUser').mockImplementationOnce(async (id: string) => {
      await realReactivate(id);
      const row = store.users.find((u) => u.id === STAFF)!;
      await store.updateUser({} as never, STAFF, {
        email: row.email,
        displayName: row.displayName,
        status: 'active',
      });
      liveAdminGrants = new Map();
    });

    const error = await act('reactivate', STAFF);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(zitadel.statusCalls).toEqual([`reactivate:z-${STAFF}`, `deactivate:z-${STAFF}`]);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: false });
  });

  it('strips nothing in ZITADEL when sync copies setRoles before phase C fails via a revoked grant; the person is denied (round 3)', async () => {
    addUser(STAFF, { roles: ['accountant'] });
    const realSetGrants = zitadel.setGrants.bind(zitadel);
    vi.spyOn(zitadel, 'setGrants').mockImplementationOnce(async (id, orgId, roles) => {
      await realSetGrants(id, orgId, roles);
      await store.replaceRoles(
        {} as never,
        { tenantId: TENANT, organizationId: STAFF_ORG },
        STAFF,
        [...roles],
      );
      liveAdminGrants = new Map();
    });

    const error = await asAdmin(['admin.roles.write'], () =>
      controller.setRoles(STAFF, { roles: ['accountant', 'founder'] }),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    // No role is stripped or re-granted: ZITADEL keeps what the set wrote, BOS closes and flags the person.
    expect(zitadel.grants.get(`z-${STAFF}`)).toEqual(['accountant', 'founder']);
    const row = store.users.find((u) => u.id === STAFF)!;
    expect(row.identityReviewRequired).toBe(true);
    expect(row.status).not.toBe('active');
  });

  it('does not reactivate ZITADEL when admin A deactivates while admin B committed a lock (FU1 item 1)', async () => {
    addUser(STAFF);
    const deactivateUser = zitadel.deactivateUser.bind(zitadel);
    vi.spyOn(zitadel, 'deactivateUser').mockImplementationOnce(async (id: string) => {
      // Admin B locked the person in both ZITADEL and DB before A's deactivateUser landed (v4.20.1 accepts
      // deactivateUser on a locked user!).
      await zitadel.lockUser(id);
      const row = store.users.find((u) => u.id === STAFF)!;
      await store.updateUser({} as never, STAFF, {
        email: row.email,
        displayName: row.displayName,
        status: 'inactive',
        lock: { reason: 'admin', lockedAt: new Date(), until: null },
      });
      await deactivateUser(id);
    });

    const error = await act('deactivate', STAFF);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'conflict' });
    // Must NOT call reactivateUser — person stays shut out in ZITADEL and DB!
    expect(zitadel.statusCalls).toEqual([`lock:z-${STAFF}`, `deactivate:z-${STAFF}`]);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: false });
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
    });
  });

  it('upgrades a row a sync turned into failed_sign_ins during phase B into an admin lock instead of 409 + undo (FU1 item 4)', async () => {
    addUser(STAFF);
    const record = vi.spyOn(audit, 'record');
    const lockUser = zitadel.lockUser.bind(zitadel);
    vi.spyOn(zitadel, 'lockUser').mockImplementationOnce(async (id: string) => {
      await lockUser(id);
      const row = store.users.find((u) => u.id === STAFF)!;
      await store.updateUser({} as never, STAFF, {
        email: row.email,
        displayName: row.displayName,
        status: 'inactive',
        lock: {
          reason: 'failed_sign_ins',
          lockedAt: new Date(),
          until: new Date(Date.now() + 60_000),
        },
      });
    });

    expect(await act('lock', STAFF)).toBeNull();
    expect(zitadel.statusCalls).toEqual([`lock:z-${STAFF}`]);
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
      lockedUntil: null,
    });
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.locked',
      entityType: 'users',
      entityId: STAFF,
      before: { status: 'inactive', lockReason: 'failed_sign_ins' },
      after: { status: 'inactive', lockReason: 'admin' },
    });
  });

  it('returns success without undoing and still writes an audit row when a concurrent write already achieved the same status outcome (FU1 item 4)', async () => {
    addUser(STAFF);
    const record = vi.spyOn(audit, 'record');
    const lockUser = zitadel.lockUser.bind(zitadel);
    vi.spyOn(zitadel, 'lockUser').mockImplementationOnce(async (id: string) => {
      await lockUser(id);
      const row = store.users.find((u) => u.id === STAFF)!;
      await store.updateUser({} as never, STAFF, {
        email: row.email,
        displayName: row.displayName,
        status: 'inactive',
        lock: { reason: 'admin', lockedAt: new Date(), until: null },
      });
    });

    expect(await act('lock', STAFF)).toBeNull();
    // Only the original lock call; no unlock compensation.
    expect(zitadel.statusCalls).toEqual([`lock:z-${STAFF}`]);
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
    });
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.locked',
      entityType: 'users',
      entityId: STAFF,
      before: { status: 'inactive', lockReason: 'admin' },
      after: { status: 'inactive', lockReason: 'admin' },
    });
  });

  it('locks a person again in ZITADEL when deactivating them fails after the unlock, and changes nothing here', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'admin' });
    const deactivateUser = vi
      .spyOn(zitadel, 'deactivateUser')
      .mockRejectedValue(new ZitadelHttpError('/DeactivateUser', 400, 'precondition'));

    const error = await act('deactivate', STAFF);

    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'identity_refused' });
    expect(deactivateUser).toHaveBeenCalledOnce();
    expect(zitadel.statusCalls).toEqual([`unlock:z-${STAFF}`, `lock:z-${STAFF}`]);
    expect(zitadel.users.get(`z-${STAFF}`)).toMatchObject({ status: 'inactive', locked: true });
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({ lockReason: 'admin' });
  });

  it('refuses to reactivate a locked user (ZITADEL holds them LOCKED, not INACTIVE): unlock is the action', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'failed_sign_ins' });

    const error = await act('reactivate', STAFF);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'wrong_status' });
    expect(zitadel.statusCalls).toEqual([]);
  });

  it('refuses to lock yourself or the only Founder of an entity', async () => {
    store.users.push({
      id: ADMIN,
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
      zitadelUserId: 'zitadel-admin',
      email: 'admin@techrida.test',
      displayName: 'Admin',
      status: 'active',
    });
    addUser(STAFF, { roles: ['founder'] });

    const own = await act('lock', ADMIN);
    const founder = await act('lock', STAFF);

    expect((own as ConflictException).getResponse()).toMatchObject({ code: 'own_account' });
    expect((founder as ConflictException).getResponse()).toEqual({
      code: 'last_founder',
      message:
        'Mina Gurung is the only Founder of Techrida Nepal. Make someone else a Founder there before you lock them.',
    });
    expect(zitadel.statusCalls).toEqual([]);
  });

  it('does not let a sync read before the lock undo it', async () => {
    addUser(STAFF);
    const stale = { ...zitadel.users.get(`z-${STAFF}`)! };
    expect(await act('lock', STAFF)).toBeNull();
    // A reconcile that listed the user before the lock now applies what it read; the re-read behind the row lock wins.
    const mirror = new UserMirror(
      fakeDb(),
      store,
      zitadel as unknown as ZitadelAdminClient,
      fakeQueue() as unknown as Queue<UsersSyncData>,
      new FakeSignOutMarks(),
    );
    const real = zitadel.getUser.bind(zitadel);
    let first = true;
    vi.spyOn(zitadel, 'getUser').mockImplementation((id: string) => {
      if (!first) return real(id);
      first = false;
      return Promise.resolve(stale);
    });

    await mirror.syncUser(`z-${STAFF}`);

    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
    });
  });

  it.each([
    ['a Founder', () => store.roles.set(STAFF, ['founder'])],
    ['someone who made a request', () => store.signedIn.add(STAFF)],
  ] as const)(
    'reactivates %s with no sign-in method as active, never as a cancellable invitation',
    async (_label, mark) => {
      addUser(STAFF, { status: 'inactive' });
      zitadel.enrolled.delete(`z-${STAFF}`);
      mark();

      expect(await act('reactivate', STAFF)).toBeNull();

      expect(store.users.find((u) => u.id === STAFF)?.status).toBe('active');
    },
  );

  it('reactivates a service (machine) user as active, never as an invitation', async () => {
    addUser(STAFF, { status: 'inactive' });
    zitadel.enrolled.delete(`z-${STAFF}`);
    zitadel.users.get(`z-${STAFF}`)!.machine = true;

    expect(await act('reactivate', STAFF)).toBeNull();

    expect(store.users.find((u) => u.id === STAFF)?.status).toBe('active');
  });

  it('reactivates a deactivated person who never enrolled as invited, so their invitation can still be cancelled', async () => {
    addUser(STAFF, { status: 'inactive' });
    zitadel.enrolled.delete(`z-${STAFF}`);
    const record = vi.spyOn(audit, 'record');

    expect(await act('reactivate', STAFF)).toBeNull();

    expect(zitadel.statusCalls).toEqual([`reactivate:z-${STAFF}`]);
    expect(store.users.find((u) => u.id === STAFF)?.status).toBe('invited');
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'users.reactivated',
        entityId: STAFF,
        after: { status: 'invited', lockReason: null },
      }),
    );
  });

  it('refuses 409 invite_cancelled to reactivate a row whose invitation was cancelled, before ZITADEL', async () => {
    addUser(STAFF, { status: 'inactive', roles: [] });
    Object.assign(
      store.users.find((u) => u.id === STAFF)!,
      { inviteCancelled: true },
    );
    zitadel.users.delete(`z-${STAFF}`);

    const error = await act('reactivate', STAFF);

    expect((error as ConflictException).getResponse()).toEqual({
      code: 'invite_cancelled',
      message: 'Invitation was cancelled; invite them again.',
    });
    expect(zitadel.statusCalls).toEqual([]);
  });

  it('reactivates a deactivated user and audits it', async () => {
    addUser(STAFF, { status: 'inactive' });
    const record = vi.spyOn(audit, 'record');

    expect(await act('reactivate', STAFF)).toBeNull();

    expect(zitadel.statusCalls).toEqual([`reactivate:z-${STAFF}`]);
    expect(store.users.find((u) => u.id === STAFF)?.status).toBe('active');
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'users.reactivated', entityId: STAFF }),
    );
  });

  it("refuses the caller's own account, compared by app user id, before ZITADEL", async () => {
    // The admin's own row in the service's store carries the app id the principal names.
    store.users.push({
      id: ADMIN,
      tenantId: TENANT,
      idpOrgId: STAFF_IDP,
      zitadelUserId: 'zitadel-admin',
      email: 'admin@techrida.test',
      displayName: 'Admin',
      status: 'active',
    });

    const error = await act('deactivate', ADMIN);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'own_account' });
    expect(zitadel.statusCalls).toEqual([]);
  });

  it('refuses the only Founder of an entity, and allows it once another Founder exists', async () => {
    addUser(STAFF, { roles: ['founder'] });

    const refused = await act('deactivate', STAFF);
    expect(refused).toBeInstanceOf(ConflictException);
    expect((refused as ConflictException).getResponse()).toEqual({
      code: 'last_founder',
      message:
        'Mina Gurung is the only Founder of Techrida Nepal. Make someone else a Founder there before you deactivate them.',
    });
    expect(zitadel.statusCalls).toEqual([]);
    expect(store.users.find((u) => u.id === STAFF)?.status).toBe('active');

    addUser(SECOND_FOUNDER, { roles: ['founder'] });
    expect(await act('deactivate', STAFF)).toBeNull();
    expect(store.users.find((u) => u.id === STAFF)?.status).toBe('inactive');
  });

  it.each([
    ['deactivate', 'invited'],
    ['deactivate', 'inactive'],
    ['reactivate', 'active'],
    ['reactivate', 'invited'],
    ['lock', 'invited'],
    ['lock', 'inactive'],
    ['unlock', 'active'],
    ['unlock', 'inactive'],
  ] as const)('refuses to %s a user who is %s (and not locked)', async (action, status) => {
    addUser(STAFF, { status });
    const error = await act(action, STAFF);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'wrong_status' });
    expect(zitadel.statusCalls).toEqual([]);
  });

  it('answers 404 for a portal user and for an unknown id', async () => {
    addUser(STAFF, { idpOrgId: CUST_IDP });
    expect(await act('deactivate', STAFF)).toBeInstanceOf(NotFoundException);
    expect(await act('deactivate', SECOND_FOUNDER)).toBeInstanceOf(NotFoundException);
    expect(zitadel.statusCalls).toEqual([]);
  });

  it('refuses 403 a caller whose live grant is gone, before ZITADEL', async () => {
    addUser(STAFF);
    liveStore.roles.set(ADMIN, ['sales']);
    const error = await asAdmin(['admin.roles.write'], () => {
      // The token still says admin.roles.write; the role cache no longer does.
      liveAdminGrants = new Map();
      return controller.deactivate(STAFF);
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(zitadel.statusCalls).toEqual([]);
  });

  it('refuses 403 a grant narrower than company scope', async () => {
    addUser(STAFF);
    const error = await runWithRequestStore('corr-12345678', () => {
      bindIdentity({
        tenantId: TENANT,
        organizationId: STAFF_ORG,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: STAFF_IDP,
        userId: 'zitadel-admin',
        roles: [],
        departmentId: null,
        tokenExp: 1_900_000_000,
      });
      bindPrincipal({
        userId: ADMIN,
        zitadelUserId: 'zitadel-admin',
        tenantId: TENANT,
        organizationId: STAFF_ORG,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: STAFF_IDP,
        roles: [],
        departmentId: null,
        status: 'active',
        grants: new Map([['admin.roles.write', 'own']]),
      });
      return controller.deactivate(STAFF);
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(zitadel.statusCalls).toEqual([]);
  });

  it('turns a ZITADEL refusal into 409 changing nothing, and an ambiguous outage into 503 that closes and flags the person (round 3)', async () => {
    addUser(STAFF);
    zitadel.failNextStatusCall = new ZitadelHttpError('/DeactivateUser', 400, 'precondition');
    const refused = await act('deactivate', STAFF);
    expect(refused).toBeInstanceOf(ConflictException);
    expect((refused as ConflictException).getResponse()).toMatchObject({
      code: 'identity_refused',
    });
    // A definite refusal on the first call applied nothing: the row is untouched.
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({ status: 'active' });
    expect(store.users.find((u) => u.id === STAFF)?.identityReviewRequired).toBeFalsy();

    // A timeout leaves ZITADEL's state unknown: the row is closed and flagged, never left open.
    zitadel.failNextStatusCall = new Error('socket hang up');
    expect(await act('deactivate', STAFF)).toBeInstanceOf(ServiceUnavailableException);
    const row = store.users.find((u) => u.id === STAFF)!;
    expect(row.status).not.toBe('active');
    expect(row.identityReviewRequired).toBe(true);
  });

  it.each(['deactivate', 'lock'] as const)(
    '%s signs the person out of every workspace and portal session (PROD-U37)',
    async (action) => {
      addUser(STAFF);
      expect(await act(action, STAFF)).toBeNull();
      expect(signOuts.signedOut).toEqual([`z-${STAFF}`]);
    },
  );

  it('unlock and reactivate sign the person out before ZITADEL reopens them, so no old session comes back', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'admin' });
    addUser(SECOND_FOUNDER, { status: 'inactive' });
    const order: string[] = [];
    const signOut = signOuts.signOutEverywhere.bind(signOuts);
    vi.spyOn(signOuts, 'signOutEverywhere').mockImplementation((id: string) => {
      order.push(`signOut:${id}`);
      return signOut(id);
    });
    const unlock = zitadel.unlockUser.bind(zitadel);
    vi.spyOn(zitadel, 'unlockUser').mockImplementation((id: string) => {
      order.push(`unlock:${id}`);
      return unlock(id);
    });
    expect(await act('unlock', STAFF)).toBeNull();
    expect(order).toEqual([`signOut:z-${STAFF}`, `unlock:z-${STAFF}`]);
    expect(await act('reactivate', SECOND_FOUNDER)).toBeNull();
    expect(signOuts.signedOut).toEqual([`z-${STAFF}`, `z-${SECOND_FOUNDER}`]);
  });

  it('refuses to reopen with 503, changing nothing, when the old sessions cannot be ended', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'admin' });
    signOuts.failNext = new Error('Command timed out');

    const error = await act('unlock', STAFF);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as Error).message).toBe(
      'Their old sessions could not be ended, so they were not reopened. Try again.',
    );
    expect(zitadel.statusCalls).toEqual([]);
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({ lockReason: 'admin' });
  });

  it('signs nobody out on a ZITADEL refusal, and signs the person out when an outage closes them', async () => {
    addUser(STAFF);
    zitadel.failNextStatusCall = new ZitadelHttpError('/LockUser', 400, 'precondition');
    expect(await act('lock', STAFF)).toBeInstanceOf(ConflictException);
    expect(signOuts.signedOut).toEqual([]);

    zitadel.failNextStatusCall = new Error('socket hang up');
    expect(await act('lock', STAFF)).toBeInstanceOf(ServiceUnavailableException);
    expect(signOuts.signedOut).toEqual([`z-${STAFF}`]);
  });

  it('still locks the person when their sessions cannot be ended, and logs it', async () => {
    addUser(STAFF);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    signOuts.failNext = new Error('Command timed out');
    expect(await act('lock', STAFF)).toBeNull();
    expect(store.users.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'admin',
    });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      'Ending the sessions of a person whose access was removed failed',
    );
  });

  it('lists a locked person with why and until when, as the directory needs to offer Unlock (F1-Q4)', async () => {
    addUser(STAFF, { status: 'inactive', lockReason: 'failed_sign_ins' });
    addUser(SECOND_FOUNDER, { status: 'inactive', lockReason: 'admin' });

    const page = await asAdmin(['admin.users.read'], () =>
      controller.list({}, { setHeader: vi.fn() }),
    );

    const until = store.users.find((u) => u.id === STAFF)?.lockedUntil;
    expect(until).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(page.items.find((u) => u.id === STAFF)).toMatchObject({
      status: 'inactive',
      lockReason: 'failed_sign_ins',
      lockedUntil: until,
    });
    expect(page.items.find((u) => u.id === SECOND_FOUNDER)).toMatchObject({
      lockReason: 'admin',
      lockedUntil: null,
    });
  });

  it.each(['lock', 'unlock'] as const)(
    'answers 404 to %s for a portal user and an unknown id, before ZITADEL',
    async (action) => {
      addUser(STAFF, { idpOrgId: CUST_IDP, status: action === 'lock' ? 'active' : 'inactive' });
      expect(await act(action, STAFF)).toBeInstanceOf(NotFoundException);
      expect(await act(action, SECOND_FOUNDER)).toBeInstanceOf(NotFoundException);
      expect(zitadel.statusCalls).toEqual([]);
    },
  );

  it.each(['lock', 'unlock'] as const)(
    'refuses 403 to %s without a company-wide admin.roles.write, before ZITADEL',
    async (action) => {
      addUser(STAFF, action === 'lock' ? {} : { status: 'inactive', lockReason: 'admin' });
      expect(await act(action, STAFF, ['admin.users.read'])).toBeInstanceOf(ForbiddenException);
      liveStore.roles.set(ADMIN, ['sales']);
      const stale = await asAdmin(['admin.roles.write'], () => {
        liveAdminGrants = new Map();
        return controller[action](STAFF);
      }).catch((e: unknown) => e);
      expect(stale).toBeInstanceOf(ForbiddenException);
      expect(zitadel.statusCalls).toEqual([]);
    },
  );

  it('lists flagged people only for the company-wide account-administration grant', async () => {
    addUser(STAFF);
    addUser(SECOND_FOUNDER);
    store.users.find((u) => u.id === STAFF)!.identityReviewRequired = true;
    // The audit read needs a real database; the zitadel-outside-tx test covers the reason it returns.
    vi.spyOn(audit, 'list').mockResolvedValue([]);
    const no = await asAdmin(['admin.users.read'], () => controller.identityReview()).catch(
      (e: unknown) => e,
    );
    expect(no).toBeInstanceOf(ForbiddenException);
    const yes = await asAdmin(['admin.users.read', 'admin.roles.write'], () =>
      controller.identityReview(),
    );
    expect(yes.items.map((i) => i.id)).toEqual([STAFF]);
  });

  it('reports canChangeStatus in the summary only for a company-wide grant', async () => {
    const yes = await asAdmin(['admin.users.read', 'admin.roles.write'], () =>
      controller.summary(),
    );
    expect(yes.canChangeStatus).toBe(true);
    const no = await asAdmin(['admin.users.read'], () => controller.summary());
    expect(no.canChangeStatus).toBe(false);
  });
});

describe('POST /v1/admin/users/:id/cancel-invite', () => {
  const INVITEE = '00000000-0000-4000-9000-000000000301';

  const addInvitee = (
    over: Partial<{ status: 'active' | 'invited' | 'inactive'; idpOrgId: string }> = {},
  ) => {
    store.users.push({
      id: INVITEE,
      tenantId: TENANT,
      idpOrgId: over.idpOrgId ?? STAFF_IDP,
      zitadelUserId: `z-${INVITEE}`,
      email: 'mina@techrida.test',
      displayName: 'Mina Gurung',
      status: over.status ?? 'invited',
    });
    store.roles.set(INVITEE, ['sales']);
    store.memberships.push({
      tenantId: TENANT,
      userId: INVITEE,
      organizationId: STAFF_ORG,
      isDefault: true,
      roleKeys: null,
      departmentId: null,
    });
    zitadel.users.set(`z-${INVITEE}`, {
      id: `z-${INVITEE}`,
      orgId: STAFF_ZORG,
      email: 'mina@techrida.test',
      displayName: 'Mina Gurung',
      // ZITADEL v4.20.8 reports a new v2 user active before they accept.
      status: 'active',
      createdAt: null,
    });
  };

  const cancel = (permissions: Permission[] = ['admin.users.invite', 'admin.roles.write']) =>
    asAdmin(permissions, () => controller.cancelInvite(INVITEE)).then(
      () => null,
      (e: unknown) => e,
    );

  it('deletes the ZITADEL user, then the row with its roles and memberships, audited, bumping and invalidating authz', async () => {
    addInvitee();
    store.cursors.set(`users.invite-pending:z-${INVITEE}`, 'pending');
    const record = vi.spyOn(audit, 'record');

    expect(await cancel()).toBeNull();

    expect(zitadel.deleted).toEqual([`z-${INVITEE}`]);
    expect(zitadel.users.has(`z-${INVITEE}`)).toBe(false);
    expect(store.users.find((u) => u.id === INVITEE)).toBeUndefined();
    expect(store.roles.get(INVITEE) ?? []).toEqual([]);
    expect(store.memberships.filter((m) => m.userId === INVITEE)).toEqual([]);
    expect(await store.isInvitePending(`z-${INVITEE}`)).toBe(false);
    expect(store.authzBumps).toBe(1);
    expect(authz.invalidations).toBe(1);
    expect(record).toHaveBeenCalledWith(expect.anything(), {
      action: 'users.invite_cancelled',
      entityType: 'users',
      entityId: INVITEE,
      meta: { userId: INVITEE, zitadelUserId: `z-${INVITEE}`, removed: 'deleted' },
    });
  });

  it('cancels a flagged invited row too', async () => {
    addInvitee();
    store.users.find((u) => u.id === INVITEE)!.identityReviewRequired = true;

    expect(await cancel()).toBeNull();
    expect(store.users.find((u) => u.id === INVITEE)).toBeUndefined();
  });

  it('refuses 403 a caller without admin.users.invite, and one whose live grant is gone, before ZITADEL', async () => {
    addInvitee();
    expect(await cancel(['admin.users.read'])).toBeInstanceOf(ForbiddenException);

    const error = await asAdmin(['admin.users.invite'], () => {
      // The token still says admin.users.invite; the role cache no longer does.
      liveAdminGrants = new Map();
      return controller.cancelInvite(INVITEE);
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);

    expect(zitadel.deleted).toEqual([]);
    expect(store.users.find((u) => u.id === INVITEE)?.status).toBe('invited');
  });

  it.each(['active', 'inactive'] as const)(
    'refuses 409 invite_accepted for an %s row without touching ZITADEL',
    async (status) => {
      addInvitee({ status });
      // An accepted person has a sign-in method; an inactive row is refused on its status alone.
      zitadel.enrolled.add(`z-${INVITEE}`);

      const error = await cancel();

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual({
        code: 'invite_accepted',
        message: 'This person has already accepted their invitation.',
      });
      expect(zitadel.deleted).toEqual([]);
      expect(store.users.find((u) => u.id === INVITEE)?.status).toBe(status);
    },
  );

  it('never re-enables an identity an admin disabled in ZITADEL: an active row with an inactive, enrolled user is refused untouched', async () => {
    addInvitee({ status: 'active' });
    zitadel.users.get(`z-${INVITEE}`)!.status = 'inactive';
    zitadel.enrolled.add(`z-${INVITEE}`);

    expect(((await cancel()) as ConflictException).getResponse()).toMatchObject({
      code: 'invite_accepted',
    });
    expect(zitadel.statusCalls).toEqual([]);
    expect(zitadel.users.get(`z-${INVITEE}`)?.status).toBe('inactive');
    expect(zitadel.deleted).toEqual([]);
  });

  it('never cancels a service (machine) user, whatever its sign-in methods', async () => {
    addInvitee({ status: 'active' });
    zitadel.users.get(`z-${INVITEE}`)!.machine = true;

    expect(await cancel()).toBeInstanceOf(NotFoundException);
    expect(zitadel.deleted).toEqual([]);
    expect(zitadel.statusCalls).toEqual([]);
    expect(store.users.find((u) => u.id === INVITEE)?.status).toBe('active');
  });

  it('cancels an active row whose person never enrolled (deactivated, then reactivated before accepting)', async () => {
    addInvitee({ status: 'active' });

    expect(await cancel()).toBeNull();

    expect(zitadel.deleted).toEqual([`z-${INVITEE}`]);
    expect(store.users.find((u) => u.id === INVITEE)).toBeUndefined();
  });

  it.each([
    ['holds Founder', () => store.roles.set(INVITEE, ['founder'])],
    ['made a request', () => store.signedIn.add(INVITEE)],
  ] as const)(
    'refuses 409 an active row that %s, even with no sign-in method, without touching ZITADEL',
    async (_label, mark) => {
      addInvitee({ status: 'active' });
      mark();

      expect(((await cancel()) as ConflictException).getResponse()).toMatchObject({
        code: 'invite_accepted',
      });
      expect(zitadel.deleted).toEqual([]);
      expect(zitadel.statusCalls).toEqual([]);
    },
  );

  it('refuses 409 an invited row whose ZITADEL user already has a sign-in method, deleting nothing', async () => {
    addInvitee();
    zitadel.enrolled.add(`z-${INVITEE}`);

    const error = await cancel();

    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'invite_accepted' });
    expect(zitadel.deleted).toEqual([]);
    expect(zitadel.users.has(`z-${INVITEE}`)).toBe(true);
    expect(store.users.find((u) => u.id === INVITEE)?.status).toBe('invited');
    expect(store.roles.get(INVITEE)).toEqual(['sales']);
  });

  it('finishes on retry when the write failed after ZITADEL deleted the user', async () => {
    addInvitee();
    const remove = vi
      .spyOn(store, 'removeInvitedUser')
      .mockRejectedValueOnce(new Error('connection reset'));

    expect(await cancel()).toBeInstanceOf(Error);
    expect(zitadel.users.has(`z-${INVITEE}`)).toBe(false);
    expect(store.users.find((u) => u.id === INVITEE)?.status).toBe('invited');

    expect(await cancel()).toBeNull();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(store.users.find((u) => u.id === INVITEE)).toBeUndefined();
  });

  it('answers 204 when the row is already gone between the read and the write', async () => {
    addInvitee();
    const original = zitadel.deleteUser.bind(zitadel);
    vi.spyOn(zitadel, 'deleteUser').mockImplementationOnce(async (id: string) => {
      await original(id);
      store.users = store.users.filter((u) => u.id !== INVITEE);
    });

    expect(await cancel()).toBeNull();
    expect(store.authzBumps).toBe(0);
  });

  it('answers 204 again for a row an earlier cancel closed (a record pointed at the person)', async () => {
    addInvitee({ status: 'inactive' });
    zitadel.users.delete(`z-${INVITEE}`);

    expect(await cancel()).toBeNull();
    expect(store.users.find((u) => u.id === INVITEE)?.status).toBe('inactive');
  });

  it('refuses 403 to cancel an invite that carries roles without admin.roles.write, as sending it would', async () => {
    addInvitee();

    expect(await cancel(['admin.users.invite'])).toBeInstanceOf(ForbiddenException);

    expect(zitadel.deleted).toEqual([]);
    expect(store.users.find((u) => u.id === INVITEE)?.status).toBe('invited');
    expect(store.roles.get(INVITEE)).toEqual(['sales']);
  });

  it('refuses 403 when the live role cache no longer holds admin.roles.write', async () => {
    addInvitee();
    const error = await asAdmin(['admin.users.invite', 'admin.roles.write'], () => {
      liveAdminGrants = new Map([['admin.users.invite', 'all']]);
      return controller.cancelInvite(INVITEE);
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(zitadel.deleted).toEqual([]);
  });

  it('cancels an invite with no roles for a holder of admin.users.invite alone', async () => {
    addInvitee();
    store.roles.set(INVITEE, []);

    expect(await cancel(['admin.users.invite'])).toBeNull();
    expect(zitadel.deleted).toEqual([`z-${INVITEE}`]);
  });

  it('refuses 403 to cancel an invite with a department placement without admin.roles.write, as sending it would', async () => {
    addInvitee();
    store.roles.set(INVITEE, []);
    store.memberships.find((m) => m.userId === INVITEE)!.departmentId = 'dept-sales';

    expect(await cancel(['admin.users.invite'])).toBeInstanceOf(ForbiddenException);
    expect(zitadel.deleted).toEqual([]);
  });

  it('keeps the identity of a person who enrolls while the invite is being cancelled', async () => {
    addInvitee();
    const id = `z-${INVITEE}`;
    // ZITADEL reads "no sign-in method", then the person sets their password before DeleteUser.
    vi.spyOn(zitadel, 'hasSignInMethod').mockImplementationOnce(() => {
      zitadel.enrolled.add(id);
      return Promise.resolve(false);
    });

    const error = await cancel();

    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'invite_accepted' });
    expect(zitadel.deleted).toEqual([]);
    expect(zitadel.users.get(id)?.status).toBe('active');
    expect(store.users.find((u) => u.id === INVITEE)?.status).toBe('invited');
  });

  it('shuts the person out of sign-in before it deletes them', async () => {
    addInvitee();
    const id = `z-${INVITEE}`;
    const original = zitadel.deleteUser.bind(zitadel);
    let stateAtDelete: string | null | undefined;
    vi.spyOn(zitadel, 'deleteUser').mockImplementationOnce(async (userId: string) => {
      stateAtDelete = zitadel.users.get(userId)?.status;
      await original(userId);
    });

    expect(await cancel()).toBeNull();
    expect(stateAtDelete).toBe('inactive');
    expect(zitadel.deleted).toEqual([id]);
  });

  it('finishes on retry when an earlier attempt deactivated the user but did not delete them', async () => {
    addInvitee();
    const id = `z-${INVITEE}`;
    vi.spyOn(zitadel, 'deleteUser').mockRejectedValueOnce(new Error('connection reset'));

    expect(await cancel()).toBeInstanceOf(Error);
    expect(zitadel.users.get(id)?.status).toBe('inactive');

    expect(await cancel()).toBeNull();
    expect(zitadel.users.has(id)).toBe(false);
    expect(store.users.find((u) => u.id === INVITEE)).toBeUndefined();
  });

  it('answers 404 for a portal user and for an unknown id', async () => {
    addInvitee({ idpOrgId: CUST_IDP });
    expect(await cancel()).toBeInstanceOf(NotFoundException);
    store.users = [];
    expect(await cancel()).toBeInstanceOf(NotFoundException);
    expect(zitadel.deleted).toEqual([]);
  });

  it('reports canCancelInviteWithRoles in the summary only with admin.roles.write as well', async () => {
    const yes = await asAdmin(['admin.users.read', 'admin.users.invite', 'admin.roles.write'], () =>
      controller.summary(),
    );
    expect(yes.canCancelInviteWithRoles).toBe(true);
    const no = await asAdmin(['admin.users.read', 'admin.users.invite'], () =>
      controller.summary(),
    );
    expect(no.canCancelInviteWithRoles).toBe(false);
  });

  it('reports canCancelInvite in the summary to any holder of admin.users.invite', async () => {
    const yes = await asAdmin(['admin.users.read', 'admin.users.invite'], () =>
      controller.summary(),
    );
    expect(yes.canCancelInvite).toBe(true);
    const no = await asAdmin(['admin.users.read'], () => controller.summary());
    expect(no.canCancelInvite).toBe(false);
  });

  it('lets a holder of a narrower admin.users.invite grant cancel an invite with no roles, as it lets them invite', async () => {
    addInvitee();
    store.roles.set(INVITEE, []);
    const error = await runWithRequestStore('corr-12345678', () => {
      bindIdentity({
        tenantId: TENANT,
        organizationId: STAFF_ORG,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: STAFF_IDP,
        userId: 'zitadel-admin',
        roles: [],
        departmentId: null,
        tokenExp: 1_900_000_000,
      });
      bindPrincipal({
        userId: ADMIN,
        zitadelUserId: 'zitadel-admin',
        tenantId: TENANT,
        organizationId: STAFF_ORG,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: STAFF_IDP,
        roles: [],
        departmentId: null,
        status: 'active',
        grants: new Map([['admin.users.invite', 'own']]),
      });
      liveAdminGrants = new Map([['admin.users.invite', 'all']]);
      return controller.cancelInvite(INVITEE);
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeNull();
    expect(zitadel.deleted).toEqual([`z-${INVITEE}`]);
  });

  it('answers 404 and deletes nothing when the ZITADEL user sits in another org', async () => {
    addInvitee();
    zitadel.users.get(`z-${INVITEE}`)!.orgId = 'some-other-org';

    expect(await cancel()).toBeInstanceOf(NotFoundException);
    expect(zitadel.deleted).toEqual([]);
    expect(store.users.find((u) => u.id === INVITEE)?.status).toBe('invited');
  });
});

describe('SqlUsersStore.emailOf', () => {
  let testDb: TestDatabase;
  let pool: Pool;
  let sqlStore: SqlUsersStore;
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  beforeAll(async () => {
    // Unmigrated: only the columns emailOf reads, this test is about the query, not the migrations.
    testDb = await createTestDatabase({ migrated: false });
    pool = new Pool({ connectionString: testDb.adminUrl, max: 2 });
    await pool.query(
      `CREATE SCHEMA app;
       CREATE TABLE app.users (id uuid PRIMARY KEY, email text, status text NOT NULL);
       INSERT INTO app.users VALUES
         ('${id(1)}', 'active@techrida.test', 'active'),
         ('${id(2)}', 'gone@techrida.test', 'inactive'),
         ('${id(3)}', 'pending@techrida.test', 'invited')`,
    );
    sqlStore = new SqlUsersStore(drizzle({ client: pool }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await testDb?.drop();
  });

  it('returns the address of an active user', async () => {
    expect(await sqlStore.emailOf(id(1))).toBe('active@techrida.test');
  });

  it('returns null for a deactivated user', async () => {
    expect(await sqlStore.emailOf(id(2))).toBeNull();
  });

  it('returns null for an invited user and for an unknown id', async () => {
    expect(await sqlStore.emailOf(id(3))).toBeNull();
    expect(await sqlStore.emailOf(id(99))).toBeNull();
  });
});

describe('SqlUsersStore against migration 0013 (ADR 0027: tenant-scoped users)', () => {
  let testDb: TestDatabase;
  let appPool: Pool;
  let db: Db;
  let sqlStore: SqlUsersStore;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
    appPool.on('error', () => undefined);
    db = drizzle({ client: appPool });
    sqlStore = new SqlUsersStore(db);
  }, 180_000);

  afterAll(async () => {
    await appPool?.end();
    await testDb?.drop();
  });

  it('upserts roles, memberships and authz_versions on the new keys, and userIdsWithRole honours role_keys', async () => {
    const tenantId = randomUUID();
    const entityId = randomUUID();
    const idpOrgId = randomUUID();
    const scope = { tenantId, organizationId: entityId };
    await withTx(db, scope, systemActor('test'), async (tx) => {
      await tx.insert(tenants).values({ id: tenantId });
      await tx.insert(organizations).values({
        id: entityId,
        tenantId,
        organizationId: entityId,
        code: 'TR',
        name: 'Techrida',
        legalName: 'Techrida Pvt. Ltd.',
        isDefault: true,
      });
      await tx.insert(idpOrgs).values({
        id: idpOrgId,
        tenantId,
        zitadelOrgId: `z-${tenantId}`,
        kind: 'staff',
        name: 'Techrida staff',
      });
    });
    expect(await sqlStore.defaultEntityOf(tenantId)).toBe(entityId);
    expect(await sqlStore.idpOrgByZitadelId(`z-${tenantId}`)).toEqual({
      idpOrgId,
      tenantId,
      zitadelOrgId: `z-${tenantId}`,
      kind: 'staff',
    });

    const fields = (z: string) => ({
      zitadelUserId: `${z}-${tenantId}`,
      idpOrgId,
      email: null,
      displayName: z,
      status: 'active' as const,
    });
    const ids = await withTx(db, scope, systemActor('test'), async (tx) => {
      const full = await sqlStore.insertUser(tx, scope, fields('full'));
      const salesOnly = await sqlStore.insertUser(tx, scope, fields('sales-only'));
      const outsider = await sqlStore.insertUser(tx, scope, fields('outsider'));
      expect(await sqlStore.ensureDefaultMembership(tx, tenantId, entityId, full)).toBe(true);
      expect(await sqlStore.ensureDefaultMembership(tx, tenantId, entityId, full)).toBe(false);
      await tx.insert(userEntities).values({
        tenantId,
        organizationId: entityId,
        userId: salesOnly,
        isDefault: true,
        roleKeys: ['sales'],
      });
      // A membership already exists, so the bootstrap rule leaves it (and its role_keys) alone.
      expect(await sqlStore.ensureDefaultMembership(tx, tenantId, entityId, salesOnly)).toBe(false);
      for (const run of [1, 2]) {
        await sqlStore.replaceRoles(tx, scope, full, ['finance']);
        await sqlStore.replaceRoles(tx, scope, salesOnly, ['finance', 'sales']);
        await sqlStore.replaceRoles(tx, scope, outsider, ['finance']);
        await sqlStore.bumpAuthzVersion(tx, scope);
        expect(run).toBeGreaterThan(0);
      }
      return { full, salesOnly, outsider };
    });

    expect(await sqlStore.rolesOf(db, tenantId, ids.salesOnly)).toEqual(['finance', 'sales']);
    expect(await sqlStore.membershipsOf(db, tenantId, ids.full)).toEqual([
      {
        organizationId: entityId,
        isDefault: true,
        roleKeys: null,
        departmentId: null,
        level: 'staff',
      },
    ]);
    // role_keys ['sales'] narrows the finance holder out; no membership at all keeps the outsider out.
    expect(await sqlStore.userIdsWithRole(scope, 'finance')).toEqual([ids.full]);
    expect(await sqlStore.userIdsWithRole(scope, 'sales')).toEqual([ids.salesOnly]);
    const version = await appPool.query<{ version: string }>(
      'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
      [tenantId],
    );
    expect(version.rows).toEqual([{ version: '2' }]);
    // The other statements that name the new columns.
    expect(await sqlStore.staffIdpOrgOf(tenantId)).toMatchObject({ idpOrgId, kind: 'staff' });
    expect((await sqlStore.listStaffIdpOrgs()).map((o) => o.idpOrgId)).toContain(idpOrgId);
    const byZ = await sqlStore.findByZitadelId(db, `full-${tenantId}`, false);
    expect(byZ).toMatchObject({ id: ids.full, tenantId, idpOrgId, status: 'active' });
    expect(await sqlStore.findById(db, scope, ids.full)).toEqual(byZ);
    await withTx(db, scope, systemActor('test'), async (tx) => {
      expect(await sqlStore.findByZitadelId(tx, `full-${tenantId}`, true)).toEqual(byZ);
      await sqlStore.updateUser(tx, ids.outsider, {
        email: null,
        displayName: 'outsider',
        status: 'inactive',
      });
    });
    const org = (await sqlStore.idpOrgById(idpOrgId))!;
    expect((await sqlStore.notInactiveInIdpOrg(db, org)).map((u) => u.id).sort()).toEqual(
      [ids.full, ids.salesOnly].sort(),
    );
    const { rows: listed, total } = await sqlStore.list(scope, { limit: 10 });
    expect(listed).toHaveLength(3);
    expect(total).toBe(3);
    expect(listed[0]).not.toHaveProperty('organizationId');
    expect(listed[0]).not.toHaveProperty('departmentId');
  }, 60_000);

  it('counts effective Founders per legal entity, and the guard refuses orphaning one with real SQL', async () => {
    const tenantId = randomUUID();
    const entityA = randomUUID();
    const entityB = randomUUID();
    const idpOrgId = randomUUID();
    const scope = { tenantId, organizationId: entityA };
    const ids = await withTx(db, scope, systemActor('test'), async (tx) => {
      await tx.insert(tenants).values({ id: tenantId });
      await tx.insert(organizations).values([
        {
          id: entityA,
          tenantId,
          organizationId: entityA,
          code: 'A',
          name: 'Alpha Entity',
          legalName: 'Alpha Entity Pvt. Ltd.',
          isDefault: true,
        },
        {
          id: entityB,
          tenantId,
          organizationId: entityB,
          code: 'B',
          name: 'Beta Entity',
          legalName: 'Beta Entity Pvt. Ltd.',
        },
      ]);
      await tx.insert(idpOrgs).values({
        id: idpOrgId,
        tenantId,
        zitadelOrgId: `z-${tenantId}`,
        kind: 'staff',
        name: 'Staff',
      });
      const add = (z: string, status: 'active' | 'inactive' = 'active') =>
        sqlStore.insertUser(tx, scope, {
          zitadelUserId: `${z}-${tenantId}`,
          idpOrgId,
          email: `${z}@techrida.test`,
          displayName: z,
          status,
        });
      const kiran = await add('kiran');
      const sita = await add('sita');
      const gone = await add('gone', 'inactive');
      const loose = await add('loose');
      await tx.insert(userEntities).values([
        { tenantId, organizationId: entityA, userId: kiran, isDefault: true },
        { tenantId, organizationId: entityB, userId: kiran },
        { tenantId, organizationId: entityA, userId: sita, isDefault: true },
        // Narrowed to sales: not a Founder in B.
        { tenantId, organizationId: entityB, userId: sita, roleKeys: ['sales'] },
        { tenantId, organizationId: entityB, userId: gone, isDefault: true },
      ]);
      // `loose` holds founder with no membership: an effective Founder nowhere.
      for (const id of [kiran, sita, gone, loose]) {
        await sqlStore.replaceRoles(tx, scope, id, ['founder']);
      }
      return { kiran, sita, gone, loose };
    });

    expect(await sqlStore.effectiveRoleHolders(db, tenantId, 'founder')).toEqual(
      [
        { organizationId: entityA, entityName: 'Alpha Entity', userId: ids.kiran },
        { organizationId: entityA, entityName: 'Alpha Entity', userId: ids.sita },
        { organizationId: entityB, entityName: 'Beta Entity', userId: ids.kiran },
      ].sort((x, y) => x.entityName.localeCompare(y.entityName) || (x.userId < y.userId ? -1 : 1)),
    );

    const zitadel = new FakeZitadel();
    const mirror = new UserMirror(
      db,
      sqlStore,
      zitadel.asClient(),
      fakeQueue() as unknown as Queue<UsersSyncData>,
      new FakeSignOutMarks(),
    );
    // Sita is a Founder in Alpha but not in Beta, so Kiran is Beta's only effective Founder.
    await expect(
      mirror.setRoles(scope, systemActor('test'), ids.kiran, ['management']),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(zitadel.setGrantsCalls).toEqual([]);
    expect(await sqlStore.rolesOf(db, tenantId, ids.kiran)).toEqual(['founder']);

    // Widening Sita's Beta membership to every role gives Beta another Founder; the removal goes through.
    await withTx(db, { tenantId, organizationId: entityB }, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.user_entities SET role_keys = NULL
            WHERE tenant_id = ${tenantId} AND organization_id = ${entityB} AND user_id = ${ids.sita}`,
      ),
    );
    await mirror.setRoles(scope, systemActor('test'), ids.kiran, ['management']);
    expect(await sqlStore.rolesOf(db, tenantId, ids.kiran)).toEqual(['management']);
  }, 60_000);

  const listRows = async (...args: Parameters<SqlUsersStore['list']>) =>
    (await sqlStore.list(...args)).rows;
  const totalOf = async (...args: Parameters<SqlUsersStore['list']>) =>
    (await sqlStore.list(...args)).total;

  async function directoryFixture(label: string) {
    const tenantId = randomUUID();
    const organizationId = randomUUID();
    const staff = randomUUID();
    const portal = randomUUID();
    const departmentId = randomUUID();
    const scope = { tenantId, organizationId };
    const ids = await withTx(db, scope, systemActor('directory-fixture'), async (tx) => {
      await tx.insert(tenants).values({ id: tenantId });
      await tx.insert(organizations).values({
        id: organizationId,
        tenantId,
        organizationId,
        code: label,
        name: label,
        legalName: label,
        isDefault: true,
      });
      await tx.insert(parties).values({
        id: portal,
        tenantId,
        code: label,
        kind: 'company',
        legalName: label,
      });
      await tx.insert(partyRoles).values({ tenantId, partyId: portal, role: 'customer' });
      await tx.insert(idpOrgs).values([
        { id: staff, tenantId, kind: 'staff', zitadelOrgId: staff, name: label },
        {
          id: portal,
          tenantId,
          kind: 'customer',
          partyId: portal,
          zitadelOrgId: portal,
          name: label,
        },
      ]);
      await tx
        .insert(departments)
        .values({ id: departmentId, tenantId, organizationId, name: 'Sales' });

      const add = (
        suffix: string,
        displayName: string | null,
        status: 'active' | 'invited' | 'inactive',
        idpOrgId = staff,
      ) =>
        sqlStore.insertUser(tx, scope, {
          zitadelUserId: `${tenantId}-${suffix}`,
          idpOrgId,
          displayName,
          email: `${suffix}@example.test`,
          status,
        });

      const alpha = await add('alpha', 'Alpha', 'active');
      const duplicate = await add('alpha-2', 'Alpha', 'invited');
      const target = await add('late%user', 'Zenith User', 'active');
      const inactive = await add('inactive', null, 'inactive');
      const outsider = await add('portal%user', 'Zenith User', 'active', portal);
      await tx
        .insert(userEntities)
        .values({ tenantId, organizationId, userId: target, departmentId });
      await sqlStore.replaceRoles(tx, scope, target, ['sales', 'finance']);
      return { alpha, duplicate, target, inactive, outsider };
    });
    return { scope, departmentId, ...ids };
  }

  it('leaves hidden rows out of the directory and its counts, and hides the recorded first-instance admin (PROD-U29)', async () => {
    const { scope, alpha, target } = await directoryFixture('U29H');
    const zitadelOf = (suffix: string) => `${scope.tenantId}-${suffix}`;
    const [staffOrg] = await db
      .execute<{ id: string }>(
        sql`SELECT id FROM app.idp_orgs WHERE tenant_id = ${scope.tenantId} AND kind = 'staff'`,
      )
      .then((r) => r.rows);
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.idp_orgs SET first_instance_admin_id = ${zitadelOf('late%user')}
            WHERE id = ${staffOrg!.id}`,
      ),
    );
    const zitadel = new FakeZitadel();
    zitadel.users.set(
      zitadelOf('late%user'),
      zUser(zitadelOf('late%user'), {
        orgId: staffOrg!.id,
        email: 'late%user@example.test',
        displayName: 'Zenith User',
      }),
    );
    zitadel.users.set(
      zitadelOf('alpha'),
      zUser(zitadelOf('alpha'), {
        orgId: staffOrg!.id,
        email: null,
        displayName: 'Alpha',
        machine: true,
      }),
    );
    const mirror = new UserMirror(
      db,
      sqlStore,
      zitadel.asClient(),
      fakeQueue() as unknown as Queue<UsersSyncData>,
      new FakeSignOutMarks(),
    );

    await mirror.syncUser(zitadelOf('late%user'));
    await mirror.syncUser(zitadelOf('alpha'));

    expect((await sqlStore.findByZitadelId(db, zitadelOf('late%user')))?.hiddenReason).toBe(
      'first_instance_admin',
    );
    expect((await sqlStore.findByZitadelId(db, zitadelOf('alpha')))?.hiddenReason).toBe(
      'service_account',
    );
    const listed = (await listRows(scope, { limit: 10 })).map(({ id }) => id);
    expect(listed).not.toContain(alpha);
    expect(listed).not.toContain(target);
    expect(listed).toHaveLength(2);
    expect(await sqlStore.summary(scope)).toMatchObject({
      total: 2,
      active: 0,
      invited: 1,
      deactivated: 1,
    });
    // A flag on a hidden row stays where an admin can see and resolve it.
    await withTx(db, scope, systemActor('test'), (tx) => sqlStore.flagIdentityReview(tx, alpha));
    expect((await sqlStore.listFlagged(scope)).map(({ id }) => id)).toEqual([alpha]);
    expect(await sqlStore.summary(scope)).toMatchObject({ total: 2, flagged: 1 });
  }, 60_000);

  it('finds just the person a full email address names, and still finds a mistyped address (PROD-U29)', async () => {
    const { scope, alpha } = await directoryFixture('U29');
    // An address that holds alpha@example.test inside it: a substring search would list them too.
    await withTx(db, scope, systemActor('test'), async (tx) => {
      const [staffOrg] = await tx
        .execute<{ id: string }>(
          sql`SELECT id FROM app.idp_orgs WHERE tenant_id = ${scope.tenantId} AND kind = 'staff'`,
        )
        .then((r) => r.rows);
      await sqlStore.insertUser(tx, scope, {
        zitadelUserId: `${scope.tenantId}-joalpha`,
        idpOrgId: staffOrg!.id,
        displayName: 'Jo Alpha',
        email: 'joalpha@example.test',
        status: 'active',
      });
    });

    const exact = await listRows(scope, { limit: 10, q: 'Alpha@Example.test' });
    expect(exact.map(({ id }) => id)).toEqual([alpha]);
    expect(await totalOf(scope, { limit: 10, q: 'alpha@example.test' })).toBe(1);
    // No exact hit: close matches still answer, so a typo in the address finds them.
    const typo = await listRows(scope, { limit: 10, q: 'alpah@example.test' });
    expect(typo.map(({ id }) => id)).toContain(alpha);
  }, 60_000);

  it('searches and filters the whole staff directory with stable sort and isolated totals', async () => {
    const first = await directoryFixture('A');
    const second = await directoryFixture('B');
    const { scope, departmentId, alpha, duplicate, target, inactive } = first;
    expect(await sqlStore.summary(scope)).toEqual({
      total: 4,
      active: 2,
      invited: 1,
      deactivated: 1,
      flagged: 0,
      departments: [{ id: departmentId, name: 'Sales' }],
    });
    expect(await sqlStore.summary(second.scope)).toMatchObject({ total: 4 });
    const sorted = [alpha, duplicate].sort();
    const pageOne = await listRows(scope, { limit: 1, sort: 'name', page: 1 });
    const pageTwo = await listRows(scope, { limit: 1, sort: 'name', page: 2 });
    expect(pageOne[0]?.id).toBe(sorted[0]);
    expect(pageTwo[0]?.id).toBe(sorted[1]);

    const matches = await listRows(scope, {
      limit: 1,
      q: '%USER',
      status: ['active'],
      role: ['sales'],
      departmentId,
    });
    expect(matches).toEqual([
      expect.objectContaining({
        id: target,
        roles: ['finance', 'sales'],
        department: { id: departmentId, name: 'Sales' },
        avatarDocumentId: null,
        lastActiveAt: null,
      }),
    ]);
    expect(AdminUserSchema.safeParse(matches[0]).success).toBe(true);
    // A search with few exact hits may add close matches after them, so only the first is pinned.
    expect((await listRows(scope, { limit: 10, q: 'zEnIth' }))[0]?.id).toBe(target);
    expect(await listRows(scope, { limit: 10, departmentId: second.departmentId })).toEqual([]);
    expect(await listRows(scope, { limit: 10, status: ['inactive'] })).toEqual([
      expect.objectContaining({ id: inactive, department: null }),
    ]);
    // Repeated values are any-of: two statuses, two roles.
    const byStatus = await listRows(scope, { limit: 10, status: ['inactive', 'invited'] });
    expect(byStatus.map(({ id }) => id).sort()).toEqual([duplicate, inactive].sort());
    const byRole = await listRows(scope, { limit: 10, role: ['finance', 'founder'] });
    expect(byRole.map(({ id }) => id)).toEqual([target]);
    // A typo finds the user, ranked after exact hits; the other tenant's user never appears.
    const typo = await listRows(scope, { limit: 10, q: 'Zenithh' });
    expect(typo[0]?.id).toBe(target);
    expect(typo.map(({ id }) => id)).not.toContain(second.target);
    // A filter narrows the fuzzy result too: the target is active, so inactive-only hides it.
    expect(await listRows(scope, { limit: 10, q: 'Zenithh', status: ['inactive'] })).toEqual([]);

    // The total counts the same scope, filters and search as the rows: the portal user and the other tenant's
    // four are never in it, and neither the page nor the id cursor changes it.
    expect(await totalOf(scope, { limit: 1 })).toBe(4);
    expect(await totalOf(scope, { limit: 1, sort: 'name', page: 9 })).toBe(4);
    expect(await listRows(scope, { limit: 1, sort: 'name', page: 9 })).toEqual([]);
    expect(await totalOf(scope, { limit: 1, after: alpha })).toBe(4);
    expect(await totalOf(scope, { limit: 1, status: ['active'] })).toBe(2);
    expect(await totalOf(scope, { limit: 1, status: ['inactive', 'invited'] })).toBe(2);
    expect(await totalOf(scope, { limit: 1, role: ['finance', 'founder'] })).toBe(1);
    expect(await totalOf(scope, { limit: 1, departmentId: second.departmentId })).toBe(0);
    // With a cursor the search is an exact substring match, so only the target's email matches.
    expect(await totalOf(scope, { limit: 1, q: '%USER', after: alpha })).toBe(1);
    // A fuzzy search counts the close matches it returns, too.
    const fuzzy = await sqlStore.list(scope, { limit: 10, q: 'Zenithh' });
    expect(fuzzy.total).toBe(fuzzy.rows.length);
    expect(await totalOf(scope, { limit: 1, q: 'Zenithh', status: ['inactive'] })).toBe(0);
  }, 60_000);

  it('throttles concurrent activity and excludes it from the audit without loosening scope', async () => {
    const first = await directoryFixture('C');
    const second = await directoryFixture('D');
    const audit = new AuditService(db);
    const countBefore = (await audit.list(first.scope, { limit: 100 })).length;
    const actor = { kind: 'user' as const, id: first.target, correlationId: 'corr-activity' };

    await Promise.all([
      sqlStore.recordActivity(first.scope, actor),
      sqlStore.recordActivity(first.scope, actor),
    ]);
    const [seen] = await listRows(first.scope, { limit: 1, sort: 'lastActive' });
    expect(seen?.id).toBe(first.target);
    expect(seen?.lastActiveAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await sqlStore.recordActivity(first.scope, actor);
    expect((await listRows(first.scope, { limit: 1, sort: 'lastActive' }))[0]?.lastActiveAt).toBe(
      seen?.lastActiveAt,
    );

    await sqlStore.recordActivity(first.scope, { ...actor, id: second.target });
    await sqlStore.recordActivity(first.scope, { ...actor, id: first.inactive });
    expect(
      (await listRows(first.scope, { limit: 4, status: ['inactive'] }))[0]?.lastActiveAt,
    ).toBeNull();
    expect(
      (await listRows(second.scope, { limit: 4 })).every(
        ({ lastActiveAt }) => lastActiveAt === null,
      ),
    ).toBe(true);
    expect(await audit.list(first.scope, { limit: 100 })).toHaveLength(countBefore);
  }, 60_000);

  it('stores, lists, expires and clears a lock on the real columns and checks (0125, F1-Q4)', async () => {
    const f = await directoryFixture('L');
    const write = (update: Parameters<SqlUsersStore['updateUser']>[2]) =>
      withTx(db, f.scope, systemActor('test'), (tx) => sqlStore.updateUser(tx, f.inactive, update));
    const base = { email: 'inactive@example.test', displayName: null, status: 'inactive' as const };
    const lockedAt = new Date('2026-11-20T10:00:00.000Z');
    const until = new Date('2026-11-20T10:15:00.000Z');
    const expiredHere = async (now: Date) =>
      (await sqlStore.expiredLocks(db, now, 1000)).filter((l) => l.tenantId === f.scope.tenantId);

    await write({ ...base, lock: { reason: 'failed_sign_ins', lockedAt, until } });

    expect(await sqlStore.findById(db, f.scope, f.inactive)).toMatchObject({
      lockReason: 'failed_sign_ins',
      lockedUntil: '2026-11-20T10:15:00.000000Z',
    });
    const listed = await listRows(f.scope, { limit: 10, status: ['inactive'] });
    expect(listed.find((r) => r.id === f.inactive)).toMatchObject({
      lockReason: 'failed_sign_ins',
    });
    expect(await expiredHere(new Date('2026-11-20T10:14:59.000Z'))).toEqual([]);
    expect(await expiredHere(until)).toEqual([{ id: f.inactive, tenantId: f.scope.tenantId }]);
    // The lock-expiry job's retry moves only the end of a failed-sign-in lock.
    const later = new Date('2026-11-20T10:45:00.000Z');
    await withTx(db, f.scope, systemActor('test'), (tx) =>
      sqlStore.postponeLock(tx, f.inactive, later),
    );
    expect(await expiredHere(until)).toEqual([]);
    expect(await sqlStore.findById(db, f.scope, f.inactive)).toMatchObject({
      lockReason: 'failed_sign_ins',
      lockedUntil: '2026-11-20T10:45:00.000000Z',
    });

    // An admin lock never ends by itself: the shape check refuses one with an end time.
    const refused: unknown = await withTx(db, f.scope, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.users SET lock_reason = 'admin', locked_until = now() WHERE id = ${f.inactive}`,
      ),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    const failure = refused as { constraint?: string; cause?: { constraint?: string } } | null;
    expect(failure?.cause?.constraint ?? failure?.constraint).toBe('users_lock_shape_check');

    // No lock in the update keeps the stored one; a status that lets the person in clears it.
    await write({ ...base, displayName: 'Renamed' });
    expect(await sqlStore.findById(db, f.scope, f.inactive)).toMatchObject({
      displayName: 'Renamed',
      lockReason: 'failed_sign_ins',
    });
    await write({ ...base, status: 'active' });
    expect(await sqlStore.findById(db, f.scope, f.inactive)).toMatchObject({
      status: 'active',
      lockReason: null,
      lockedUntil: null,
    });
    expect(await expiredHere(until)).toEqual([]);
  }, 60_000);

  it('migration 0126 turns stored timed locks into admin locks, audited as system:migration-0126 (P2-1)', async () => {
    const f = await directoryFixture('M');
    await withTx(db, f.scope, systemActor('test'), (tx) =>
      sqlStore.updateUser(tx, f.inactive, {
        email: 'inactive@example.test',
        displayName: null,
        status: 'inactive',
        lock: {
          reason: 'failed_sign_ins',
          lockedAt: new Date('2026-11-20T10:00:00.000Z'),
          until: new Date('2026-11-20T10:15:00.000Z'),
        },
      }),
    );
    const migration = readFileSync(
      new URL(
        '../../../../../packages/db/migrations/0126_user_locks_admin_default.sql',
        import.meta.url,
      ),
      'utf8',
    );
    const owner = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
    try {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        for (const statement of migration.split('--> statement-breakpoint')) {
          await client.query(statement);
        }
        await client.query('COMMIT');
      } finally {
        client.release();
      }

      expect(await sqlStore.findById(db, f.scope, f.inactive)).toMatchObject({
        status: 'inactive',
        lockReason: 'admin',
        lockedUntil: null,
      });
      const audited = await owner.query<{ reason: string }>(
        `SELECT after->>'lock_reason' AS reason FROM audit.audit_events
         WHERE entity_id = $1 AND actor_id = 'system:migration-0126'`,
        [f.inactive],
      );
      expect(audited.rows).toEqual([{ reason: 'admin' }]);
    } finally {
      await owner.end();
    }
  }, 60_000);

  it('removes a cancelled invitee: deletes the row, or closes it when a record points at the person', async () => {
    const tenantId = randomUUID();
    const entityId = randomUUID();
    const idpOrgId = randomUUID();
    const departmentId = randomUUID();
    const scope = { tenantId, organizationId: entityId };
    await withTx(db, scope, systemActor('test'), async (tx) => {
      await tx.insert(tenants).values({ id: tenantId });
      await tx.insert(organizations).values({
        id: entityId,
        tenantId,
        organizationId: entityId,
        code: 'TR',
        name: 'Techrida',
        legalName: 'Techrida Pvt. Ltd.',
        isDefault: true,
      });
      await tx.insert(idpOrgs).values({
        id: idpOrgId,
        tenantId,
        zitadelOrgId: `z-${tenantId}`,
        kind: 'staff',
        name: 'Techrida staff',
      });
      await tx.insert(departments).values({
        id: departmentId,
        tenantId,
        organizationId: entityId,
        name: 'Sales',
      });
    });
    const invite = (z: string) =>
      withTx(db, scope, systemActor('test'), async (tx) => {
        const id = await sqlStore.insertUser(tx, scope, {
          zitadelUserId: `${z}-${tenantId}`,
          idpOrgId,
          email: `${z}@techrida.test`,
          displayName: z,
          status: 'invited',
        });
        await sqlStore.ensureDefaultMembership(tx, tenantId, entityId, id);
        await sqlStore.replaceRoles(tx, scope, id, ['sales']);
        return id;
      });
    const remove = (id: string) =>
      withTx(db, scope, systemActor('test'), async (tx) => {
        const row = await sqlStore.findById(tx, scope, id, true);
        return sqlStore.removeInvitedUser(tx, scope, row!);
      });

    // Invited as the head of a department: the membership trigger clears the head, so nothing blocks the delete.
    const clean = await invite('clean');
    await withTx(db, scope, systemActor('test'), (tx) =>
      sqlStore.placeMembership(tx, tenantId, entityId, clean, { departmentId, level: 'head' }),
    );
    await sqlStore.markInvitePending(`clean-${tenantId}`);
    expect(await remove(clean)).toBe('deleted');
    expect(await sqlStore.findById(db, scope, clean)).toBeNull();
    expect(await sqlStore.rolesOf(db, tenantId, clean)).toEqual([]);
    expect(await sqlStore.membershipsOf(db, tenantId, clean)).toEqual([]);
    expect(await sqlStore.isInvitePending(`clean-${tenantId}`)).toBe(false);

    // A notification already points at this person: the delete would break its foreign key, so the row is closed.
    const referenced = await invite('referenced');
    const clean2 = await invite('untouched');
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.insert(notifications).values({
        tenantId,
        organizationId: entityId,
        userId: referenced,
        title: 'Welcome',
        body: 'Hello',
        link: '/inbox',
        dedupeKey: 'welcome',
      }),
    );
    expect(await remove(referenced)).toBe('closed');
    expect(await sqlStore.findById(db, scope, referenced)).toMatchObject({
      status: 'inactive',
      inviteCancelled: true,
    });
    expect(await sqlStore.rolesOf(db, tenantId, referenced)).toEqual([]);
    expect(await sqlStore.membershipsOf(db, tenantId, referenced)).toEqual([]);

    // A row used again (its status leaves inactive) is no longer a cancelled invitation.
    await withTx(db, scope, systemActor('test'), (tx) =>
      sqlStore.updateUser(tx, referenced, {
        email: 'referenced@techrida.test',
        displayName: 'referenced',
        status: 'invited',
      }),
    );
    expect(await sqlStore.findById(db, scope, referenced)).toMatchObject({
      inviteCancelled: false,
    });
    expect(await sqlStore.findById(db, scope, clean2)).toMatchObject({ inviteCancelled: false });
  });

  it('places an invitee in a department at a level on the real membership row (F1-Q50)', async () => {
    const f = await directoryFixture('P');
    await withTx(db, f.scope, systemActor('test'), async (tx) => {
      expect(
        await sqlStore.departmentForPlacement(tx, f.scope.tenantId, f.departmentId),
      ).toMatchObject({
        organizationId: f.scope.organizationId,
        status: 'active',
        headUserId: null,
      });
      await sqlStore.ensureDefaultMembership(tx, f.scope.tenantId, f.scope.organizationId, f.alpha);
      await sqlStore.placeMembership(tx, f.scope.tenantId, f.scope.organizationId, f.alpha, {
        departmentId: f.departmentId,
        level: 'manager',
      });
    });

    expect(await sqlStore.membershipsOf(db, f.scope.tenantId, f.alpha)).toEqual([
      expect.objectContaining({ departmentId: f.departmentId, level: 'manager' }),
    ]);
  }, 60_000);
});
