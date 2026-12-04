// Test doubles for k-users: an in-memory UsersStore with the same dedupe and upsert semantics as the
// SQL, a fake ZITADEL, a fake queue and a db whose transaction just runs the callback.
// Test-only: imported by *.test.ts files, never by runtime code.
import type { AccessLevel, RoleKey } from '@bos/contracts';

import type { Db, DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import { SignOutMarks } from './sign-out-marks';
import {
  type EffectiveRoleHolder,
  type IdpOrgRow,
  type ListedUser,
  type ListedUsers,
  type MembershipRow,
  type PendingFounderRemoval,
  type PlacementDepartment,
  type Queryable,
  type ExpiredLock,
  type UserFields,
  type UserHiddenReason,
  type UserLock,
  type UserRow,
  type UserUpdate,
  UsersStore,
  type ZitadelEventKey,
} from './users.store';
import {
  type NamedKey,
  type SecondFactors,
  type SignInPolicy,
  type ZitadelAdminClient,
  ZITADEL_ENDPOINTS,
  ZitadelHttpError,
  type ZitadelUser,
  type ZitadelUserPage,
} from './zitadel-admin.client';

export const TENANT = '00000000-0000-4000-8000-000000000001';
/** The tenant's default legal entity (ADR 0027): bootstrap memberships land here. */
export const STAFF_ORG = '00000000-0000-4000-8000-0000000000aa';
export const STAFF_IDP = '00000000-0000-4000-8000-0000000001aa';
export const STAFF_ZORG = 'z-staff';
export const CUST_IDP = '00000000-0000-4000-8000-0000000001cc';
export const CUST_ZORG = 'z-customer';

/**
 * Counts the transactions withTx opened, so a test can see that writes went through it, and how many are open now, so
 * a fake ZITADEL can refuse to be called inside one.
 */
export function fakeDb(): Db & { txCount: number; open: number } {
  const tx = { execute: () => Promise.resolve({ rows: [] }) } as unknown as DbTransaction;
  const db = {
    txCount: 0,
    open: 0,
    async transaction<T>(fn: (t: DbTransaction) => Promise<T>): Promise<T> {
      db.txCount += 1;
      db.open += 1;
      try {
        return await fn(tx);
      } finally {
        db.open -= 1;
      }
    },
  };
  return db as unknown as Db & { txCount: number; open: number };
}

export class FakeUsersStore extends UsersStore {
  /** firstInstanceAdminId: the column bootstrap-prod writes on the staff org (0235). */
  orgs: (IdpOrgRow & { firstInstanceAdminId?: string | null })[] = [
    { idpOrgId: STAFF_IDP, tenantId: TENANT, zitadelOrgId: STAFF_ZORG, kind: 'staff' },
    { idpOrgId: CUST_IDP, tenantId: TENANT, zitadelOrgId: CUST_ZORG, kind: 'customer' },
  ];
  defaultEntities = new Map<string, string>([[TENANT, STAFF_ORG]]);
  /** organizations.name by entity id, for the last-Founder message. */
  entityNames = new Map<string, string>([[STAFF_ORG, 'Techrida Nepal']]);
  users: UserRow[] = [];
  memberships: (MembershipRow & { tenantId: string; userId: string })[] = [];
  roles = new Map<string, RoleKey[]>();
  events = new Set<string>();
  cursors = new Map<string, string>();
  authzBumps = 0;
  scope: TxScope = { tenantId: TENANT, organizationId: STAFF_ORG };
  private seq = 0;

  idpOrgByZitadelId(z: string) {
    return Promise.resolve(this.orgs.find((o) => o.zitadelOrgId === z) ?? null);
  }
  idpOrgById(id: string) {
    return Promise.resolve(this.orgs.find((o) => o.idpOrgId === id) ?? null);
  }
  staffIdpOrgOf(tenantId: string) {
    return Promise.resolve(
      this.orgs.find((o) => o.tenantId === tenantId && o.kind === 'staff') ?? null,
    );
  }
  listStaffIdpOrgs() {
    return Promise.resolve(this.orgs.filter((o) => o.kind === 'staff'));
  }
  defaultEntityOf(tenantId: string) {
    return Promise.resolve(this.defaultEntities.get(tenantId) ?? null);
  }
  txScope() {
    return Promise.resolve(this.scope);
  }
  /** Copies, as the SQL store returns: a change made after the read does not show in the row read. */
  findByZitadelId(_q: Queryable, z: string) {
    return Promise.resolve(this.found(this.users.find((u) => u.zitadelUserId === z)));
  }
  findById(_q: Queryable, s: TxScope, id: string, _lock?: boolean) {
    return Promise.resolve(
      this.found(this.users.find((u) => u.id === id && u.tenantId === s.tenantId)),
    );
  }
  private found(row: UserRow | undefined): UserRow | null {
    return row ? { ...row, version: row.version ?? '0' } : null;
  }
  private versions = 0;
  /** As `updated_at = now()` does: every write gives the row a new version. */
  private touch(row: UserRow) {
    this.versions += 1;
    row.version = `v${this.versions}`;
  }
  insertUser(_tx: DbTransaction, s: TxScope, u: UserFields) {
    const existing = this.users.find((x) => x.zitadelUserId === u.zitadelUserId);
    if (existing) return Promise.resolve(existing.id);
    this.seq += 1;
    const id = `00000000-0000-4000-9000-${String(this.seq).padStart(12, '0')}`;
    const row: UserRow = { id, tenantId: s.tenantId, ...u };
    this.touch(row);
    this.users.push(row);
    return Promise.resolve(id);
  }
  /** Ids of users the tenancy interceptor recorded a request for (app.users.last_active_at is set). */
  signedIn = new Set<string>();
  private neverSignedIn(u: UserRow): boolean {
    return (
      !this.signedIn.has(u.id) &&
      u.identityReviewRequired !== true &&
      !(this.roles.get(u.id) ?? []).includes('founder')
    );
  }
  private reopenCandidate(u: UserRow): boolean {
    return u.status === 'active' && !u.lockReason && this.neverSignedIn(u);
  }
  mayReopenAsInvite(_tx: DbTransaction, userId: string) {
    const u = this.users.find((x) => x.id === userId);
    return Promise.resolve(u !== undefined && this.neverSignedIn(u));
  }
  listReopenCandidates() {
    return Promise.resolve(
      this.users.filter((u) => this.reopenCandidate(u)).map((u) => ({ ...u })),
    );
  }
  listPortalInvites(after: string | null, limit: number) {
    const portal = new Set(this.orgs.filter((o) => o.kind !== 'staff').map((o) => o.idpOrgId));
    return Promise.resolve(
      this.users
        .filter(
          (u) =>
            u.status === 'invited' &&
            !u.identityReviewRequired &&
            portal.has(u.idpOrgId) &&
            (after === null || u.id > after),
        )
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, limit)
        .map((u) => ({ id: u.id, tenantId: u.tenantId, zitadelUserId: u.zitadelUserId })),
    );
  }
  isReopenCandidate(_tx: DbTransaction, userId: string) {
    const u = this.users.find((x) => x.id === userId);
    return Promise.resolve(u !== undefined && this.reopenCandidate(u));
  }
  /** Every updateUser call, in order (the lock tests read what was written). */
  updates: { id: string; update: UserUpdate }[] = [];
  updateUser(_tx: DbTransaction, id: string, u: UserUpdate) {
    this.updates.push({ id, update: u });
    const row = this.users.find((x) => x.id === id);
    if (row) {
      const { lock, ...fields } = u;
      Object.assign(row, fields);
      // As the trigger of migration 0190: a flagged person is never active.
      if (row.identityReviewRequired === true && row.status === 'active') row.status = 'inactive';
      // As the SQL store: a status other than inactive clears the lock; undefined keeps it.
      const next = u.status === 'inactive' ? lock : null;
      if (next === null) {
        row.lockReason = null;
        row.lockedUntil = null;
      } else if (next) {
        row.lockReason = next.reason;
        row.lockedUntil = next.until?.toISOString() ?? null;
      }
      this.touch(row);
    }
    return Promise.resolve();
  }
  flagIdentityReview(_tx: DbTransaction, id: string, lock?: UserLock) {
    const row = this.users.find((x) => x.id === id);
    if (row) {
      row.identityReviewRequired = true;
      if (row.status === 'active') row.status = 'inactive';
      if (lock) {
        row.lockReason = lock.reason;
        row.lockedUntil = lock.until?.toISOString() ?? null;
      }
      this.touch(row);
    }
    return Promise.resolve();
  }
  clearIdentityReview(_tx: DbTransaction, id: string) {
    const row = this.users.find((x) => x.id === id);
    if (row) {
      row.identityReviewRequired = false;
      this.touch(row);
    }
    return Promise.resolve();
  }
  postponeLock(_tx: DbTransaction, id: string, until: Date) {
    const row = this.users.find((x) => x.id === id && x.lockReason === 'failed_sign_ins');
    if (row) {
      row.lockedUntil = until.toISOString();
      this.touch(row);
    }
    return Promise.resolve();
  }
  expiredLocks(_q: Queryable, now: Date, limit: number): Promise<ExpiredLock[]> {
    return Promise.resolve(
      this.users
        .filter(
          (u) =>
            u.lockReason === 'failed_sign_ins' &&
            u.identityReviewRequired !== true &&
            u.lockedUntil != null &&
            Date.parse(u.lockedUntil) <= now.getTime(),
        )
        .sort((a, b) => Date.parse(a.lockedUntil ?? '') - Date.parse(b.lockedUntil ?? ''))
        .slice(0, limit)
        .map((u) => ({ id: u.id, tenantId: u.tenantId })),
    );
  }
  notInactiveInIdpOrg(_q: Queryable, o: IdpOrgRow) {
    return Promise.resolve(
      this.users.filter((u) => u.idpOrgId === o.idpOrgId && u.status !== 'inactive'),
    );
  }
  firstInstanceAdminOf(_q: Queryable, idpOrgId: string) {
    return Promise.resolve(
      this.orgs.find((o) => o.idpOrgId === idpOrgId)?.firstInstanceAdminId ?? null,
    );
  }
  hideUser(_tx: DbTransaction, userId: string, reason: UserHiddenReason) {
    const row = this.users.find((u) => u.id === userId);
    if (row && !row.hiddenReason) {
      row.hiddenReason = reason;
      this.touch(row);
    }
    return Promise.resolve();
  }
  showPerson(_tx: DbTransaction, userId: string) {
    const row = this.users.find((u) => u.id === userId);
    if (row?.hiddenReason === 'service_account') {
      row.hiddenReason = null;
      this.touch(row);
    }
    return Promise.resolve();
  }
  membershipsOf(_q: Queryable, tenantId: string, userId: string): Promise<MembershipRow[]> {
    return Promise.resolve(
      this.memberships
        .filter((m) => m.tenantId === tenantId && m.userId === userId)
        .map(({ organizationId, isDefault, roleKeys, departmentId, level }) => ({
          organizationId,
          isDefault,
          roleKeys,
          departmentId,
          // Only when a test set one: the SQL store always answers a level, but most fixtures predate it.
          ...(level === undefined ? {} : { level }),
        })),
    );
  }
  ensureDefaultMembership(_tx: DbTransaction, tenantId: string, entityId: string, userId: string) {
    if (this.memberships.some((m) => m.tenantId === tenantId && m.userId === userId)) {
      return Promise.resolve(false);
    }
    this.memberships.push({
      tenantId,
      userId,
      organizationId: entityId,
      isDefault: true,
      roleKeys: null,
      departmentId: null,
    });
    return Promise.resolve(true);
  }
  /** Departments by id, with the tenant they belong to. */
  departments = new Map<string, PlacementDepartment & { tenantId: string }>();
  departmentForPlacement(_q: Queryable, tenantId: string, departmentId: string) {
    const found = this.departments.get(departmentId);
    if (!found || found.tenantId !== tenantId) return Promise.resolve(null);
    const { organizationId, name, status, headUserId } = found;
    return Promise.resolve({ organizationId, name, status, headUserId });
  }
  placeMembership(
    _tx: DbTransaction,
    tenantId: string,
    organizationId: string,
    userId: string,
    placement: { departmentId: string | null; level: AccessLevel },
  ) {
    const row = this.memberships.find(
      (m) => m.tenantId === tenantId && m.organizationId === organizationId && m.userId === userId,
    );
    if (row) Object.assign(row, placement);
    return Promise.resolve();
  }
  rolesOf(_q: Queryable, _tenantId: string, id: string) {
    return Promise.resolve([...(this.roles.get(id) ?? [])].sort());
  }
  replaceRoles(_tx: DbTransaction, _s: TxScope, id: string, roles: readonly RoleKey[]) {
    this.roles.set(id, [...roles]);
    return Promise.resolve();
  }
  bumpAuthzVersion() {
    this.authzBumps += 1;
    return Promise.resolve();
  }
  userIdsWithRole(s: TxScope, role: RoleKey) {
    return Promise.resolve(
      this.users
        .filter(
          (u) =>
            u.tenantId === s.tenantId &&
            u.status === 'active' &&
            (this.roles.get(u.id) ?? []).includes(role) &&
            this.memberships.some(
              (m) =>
                m.userId === u.id &&
                m.organizationId === s.organizationId &&
                (m.roleKeys === null || m.roleKeys.includes(role)),
            ),
        )
        .map((u) => u.id),
    );
  }
  async userIdsWithRoles(s: TxScope, roles: readonly RoleKey[]) {
    return new Map(
      await Promise.all(
        roles.map(async (role) => [role, await this.userIdsWithRole(s, role)] as const),
      ),
    );
  }
  effectiveRoleHolders(_q: Queryable, tenantId: string, role: RoleKey) {
    const holders: EffectiveRoleHolder[] = [];
    for (const m of this.memberships) {
      if (m.tenantId !== tenantId || (m.roleKeys !== null && !m.roleKeys.includes(role))) continue;
      const user = this.users.find((u) => u.id === m.userId && u.tenantId === tenantId);
      if (user?.status !== 'active' || !(this.roles.get(user.id) ?? []).includes(role)) continue;
      holders.push({
        organizationId: m.organizationId,
        entityName: this.entityNames.get(m.organizationId) ?? m.organizationId,
        userId: user.id,
      });
    }
    return Promise.resolve(holders);
  }
  emailOf(id: string) {
    return Promise.resolve(this.users.find((u) => u.id === id)?.email ?? null);
  }
  /** Every staff user of the tenant; filters, search and paging are the SQL store's job. */
  list(s: TxScope): Promise<ListedUsers> {
    const rows = this.staff(s);
    return Promise.resolve({ rows, total: rows.length });
  }
  private staff(s: TxScope): ListedUser[] {
    return this.users
      .filter(
        (u) =>
          u.tenantId === s.tenantId &&
          this.orgs.some((o) => o.idpOrgId === u.idpOrgId && o.kind === 'staff'),
      )
      .map((u) => ({
        ...u,
        avatarDocumentId: null,
        roles: this.roles.get(u.id) ?? [],
        department: null,
        lastActiveAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      }));
  }
  listFlagged(scope: TxScope) {
    return Promise.resolve(
      this.staff(scope)
        .filter((u) => u.identityReviewRequired === true)
        .map((u) => ({
          id: u.id,
          email: u.email,
          displayName: u.displayName,
          status: u.status,
          flaggedAt: null,
        })),
    );
  }
  summary(scope: TxScope) {
    const users = this.staff(scope);
    return Promise.resolve({
      total: users.length,
      active: users.filter(({ status }) => status === 'active').length,
      invited: users.filter(({ status }) => status === 'invited').length,
      deactivated: users.filter(({ status }) => status === 'inactive').length,
      flagged: users.filter(({ identityReviewRequired }) => identityReviewRequired === true).length,
      departments: [],
    });
  }
  recordActivity() {
    return Promise.resolve();
  }
  recordEvent(e: ZitadelEventKey) {
    const key = `${e.instanceId}|${e.aggregateId}|${e.sequence}`;
    if (this.events.has(key)) return Promise.resolve(false);
    this.events.add(key);
    return Promise.resolve(true);
  }
  markInvitePending(zitadelUserId: string) {
    this.cursors.set(`users.invite-pending:${zitadelUserId}`, 'pending');
    return Promise.resolve();
  }
  clearInvitePending(_tx: DbTransaction, zitadelUserId: string) {
    this.cursors.delete(`users.invite-pending:${zitadelUserId}`);
    return Promise.resolve();
  }
  removeInvitedUser(_tx: DbTransaction, s: TxScope, user: UserRow) {
    this.roles.delete(user.id);
    this.memberships = this.memberships.filter(
      (m) => !(m.tenantId === s.tenantId && m.userId === user.id),
    );
    this.cursors.delete(`users.invite-pending:${user.zitadelUserId}`);
    this.users = this.users.filter((u) => u.id !== user.id);
    return Promise.resolve('deleted' as const);
  }
  isInvitePending(zitadelUserId: string) {
    return Promise.resolve(this.cursors.get(`users.invite-pending:${zitadelUserId}`) === 'pending');
  }
  getCursor(name: string) {
    return Promise.resolve(this.cursors.get(name) ?? null);
  }
  setCursor(name: string, cursor: string) {
    this.cursors.set(name, cursor);
    return Promise.resolve();
  }
  founderLeases = new Map<string, string>();
  /** Tenants whose held lease counts as past its TTL: the next other holder takes it over. */
  expiredLeases = new Set<string>();
  /** Every claim that won, in order: whether it was a TTL takeover. */
  claims: { tenantId: string; leaseId: string; ttlTakeover: boolean }[] = [];
  claimFounderLeaseWithOrigin(
    tenantId: string,
    leaseId: string,
    _ttlSeconds?: number,
    _timeoutMs?: number,
  ) {
    const held = this.founderLeases.get(tenantId);
    let ttlTakeover = false;
    if (held !== undefined && held !== leaseId) {
      if (!this.expiredLeases.has(tenantId))
        return Promise.resolve({ claimed: false, ttlTakeover });
      ttlTakeover = true;
      this.expiredLeases.delete(tenantId);
    }
    this.founderLeases.set(tenantId, leaseId);
    this.claims.push({ tenantId, leaseId, ttlTakeover });
    return Promise.resolve({ claimed: true, ttlTakeover });
  }
  releaseFounderLease(tenantId: string, leaseId: string) {
    if (this.founderLeases.get(tenantId) === leaseId) this.founderLeases.delete(tenantId);
    return Promise.resolve();
  }
  /** The outstanding Founder removal per tenant; it stays across a release and passes to the next holder. */
  founderRemovals = new Map<string, PendingFounderRemoval>();
  recordFounderRemoval(tenantId: string, leaseId: string, removal: PendingFounderRemoval) {
    if (this.founderLeases.get(tenantId) !== leaseId || this.founderRemovals.has(tenantId)) {
      return Promise.resolve(false);
    }
    this.founderRemovals.set(tenantId, removal);
    return Promise.resolve(true);
  }
  outstandingFounderRemoval(tenantId: string, leaseId: string) {
    if (this.founderLeases.get(tenantId) !== leaseId) return Promise.resolve(null);
    return Promise.resolve(this.founderRemovals.get(tenantId) ?? null);
  }
  settleFounderRemoval(tenantId: string, leaseId: string, _q?: Queryable) {
    if (this.founderLeases.get(tenantId) !== leaseId) return Promise.resolve(false);
    this.founderRemovals.delete(tenantId);
    return Promise.resolve(true);
  }
}

/**
 * ZITADEL as a map of users and grants; listUsers pages by `pageSize`. The knobs below reproduce the
 * ways the real list call can lie: `ignoreOffset` (always serves the first page), `hiddenFromList`
 * (a user getUser still returns but the list omits), `totalOverride`/`omitTotal` (a wrong or absent
 * totalResult) and `onListUsers` (something happens in ZITADEL while a pass is running).
 */
/** Records whom `signOutEverywhere` signed out; `failNext` makes the next call reject once. */
export class FakeSignOutMarks extends SignOutMarks {
  signedOut: string[] = [];
  failNext: Error | null = null;
  signOutEverywhere(zitadelUserId: string): Promise<void> {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      return Promise.reject(error);
    }
    this.signedOut.push(zitadelUserId);
    return Promise.resolve();
  }
}

export class FakeZitadel {
  users = new Map<string, ZitadelUser>();
  grants = new Map<string, RoleKey[]>();
  grantOrgs = new Map<string, string>();
  pageSize = 2;
  failListFor = new Set<string>();
  setGrantsCalls: { userId: string; orgId: string; roles: RoleKey[] }[] = [];
  getUserCalls: string[] = [];
  listUsersCalls = 0;
  ignoreOffset = false;
  hiddenFromList = new Set<string>();
  totalOverride: number | null = null;
  omitTotal = false;
  onListUsers: ((call: number) => void) | null = null;

  /** Users with a password, passkey, second factor or IdP link (ListAuthenticationMethodTypes is not empty). */
  enrolled = new Set<string>();
  hasSignInMethod(id: string) {
    return Promise.resolve(this.enrolled.has(id));
  }
  getUser(id: string) {
    this.getUserCalls.push(id);
    return Promise.resolve(this.users.get(id) ?? null);
  }
  listUsers(orgId: string, cursor?: string | null): Promise<ZitadelUserPage> {
    if (this.failListFor.has(orgId)) return Promise.reject(new Error('ZITADEL 503'));
    this.listUsersCalls += 1;
    this.onListUsers?.(this.listUsersCalls);
    const all = [...this.users.values()].filter(
      (u) => u.orgId === orgId && !this.hiddenFromList.has(u.id),
    );
    const requested = cursor ? Number(cursor) : 0;
    const served = this.ignoreOffset ? 0 : requested;
    const users = all.slice(served, served + this.pageSize);
    // Like the real client: the next cursor comes from the offset it asked for, not from what it got.
    const next = requested + users.length;
    return Promise.resolve({
      users,
      nextCursor: next < all.length ? String(next) : null,
      totalResult: this.omitTotal ? null : (this.totalOverride ?? all.length),
    });
  }
  listGrants(id: string, orgId: string) {
    if (!orgId) return Promise.resolve([]);
    const ownerOrg = this.grantOrgs.get(id) ?? this.users.get(id)?.orgId;
    if (ownerOrg !== undefined && ownerOrg !== orgId) return Promise.resolve([]);
    return Promise.resolve([...(this.grants.get(id) ?? [])]);
  }
  createHuman() {
    return Promise.resolve('z-new');
  }
  setGrants(userId: string, orgId: string, roles: RoleKey[]) {
    this.setGrantsCalls.push({ userId, orgId, roles });
    this.grants.set(userId, roles);
    this.grantOrgs.set(userId, orgId);
    return Promise.resolve();
  }
  sendInviteCode() {
    return Promise.resolve();
  }
  statusCalls: string[] = [];
  lockUser(userId: string) {
    applyZitadelStatusTransition(this.users.get(userId), 'lock');
    this.statusCalls.push(`lock:${userId}`);
    return Promise.resolve();
  }
  unlockUser(userId: string) {
    applyZitadelStatusTransition(this.users.get(userId), 'unlock');
    this.statusCalls.push(`unlock:${userId}`);
    return Promise.resolve();
  }
  deactivateUser(userId: string) {
    applyZitadelStatusTransition(this.users.get(userId), 'deactivate');
    this.statusCalls.push(`deactivate:${userId}`);
    return Promise.resolve();
  }
  reactivateUser(userId: string) {
    applyZitadelStatusTransition(this.users.get(userId), 'reactivate');
    this.statusCalls.push(`reactivate:${userId}`);
    return Promise.resolve();
  }

  // ---- PROD-U34: a person's own sign-in methods. Writes change `methods` at once; while `lagging`, the lists answer
  // the state frozen when the lag started, as ZITADEL's eventually consistent read side does for a few seconds.

  methods = new Map<string, FakeSignInMethods>();
  policy: SignInPolicy = {
    forceMfa: true,
    passwordAllowed: true,
    authenticatorAppAllowed: true,
    securityKeysAllowed: true,
    passkeysAllowed: true,
  };
  /** Every security write, as `<rpc>:<userId>[:<id>]`; never a password, code or secret. */
  securityCalls: string[] = [];
  /** The next verify applies at once but answers only when this settles: a slow answer from ZITADEL. */
  holdVerifyAnswer: Promise<void> | null = null;
  /** The next security write throws this instead of running. */
  failNextWrite: Error | null = null;
  private frozen: Map<string, FakeSignInMethods> | null = null;

  startLag(): void {
    this.frozen = structuredClone(this.methods);
  }
  catchUp(): void {
    this.frozen = null;
  }

  private seen(id: string): FakeSignInMethods {
    return (this.frozen ?? this.methods).get(id) ?? emptySignInMethods();
  }
  private own(id: string): FakeSignInMethods {
    let m = this.methods.get(id);
    if (m === undefined) {
      m = emptySignInMethods();
      this.methods.set(id, m);
    }
    return m;
  }
  private write(call: string): void {
    const failure = this.failNextWrite;
    this.failNextWrite = null;
    if (failure) throw failure;
    this.securityCalls.push(call);
  }

  listSecondFactors(id: string): Promise<SecondFactors> {
    const m = this.seen(id);
    return Promise.resolve({
      authenticatorApp: m.app === 'ready',
      securityKeys: [...m.securityKeys],
      otherOneTimeCodes: m.otherOneTimeCodes,
    });
  }
  listPasskeys(id: string): Promise<NamedKey[]> {
    return Promise.resolve([...this.seen(id).passkeys]);
  }
  hasPassword(id: string): Promise<boolean> {
    return Promise.resolve(this.seen(id).password !== null);
  }
  /** A login policy of its own for one ZITADEL org; every other org has `policy`. */
  orgPolicies = new Map<string, SignInPolicy>();
  signInPolicy(zitadelOrgId: string): Promise<SignInPolicy> {
    return Promise.resolve({ ...(this.orgPolicies.get(zitadelOrgId) ?? this.policy) });
  }
  loginNames = new Map<string, string>();
  preferredLoginName(id: string): Promise<string | null> {
    return Promise.resolve(this.loginNames.get(id) ?? null);
  }
  async changePassword(id: string, current: string, next: string): Promise<void> {
    await Promise.resolve();
    const m = this.own(id);
    if (m.password !== current) {
      throw new ZitadelHttpError(
        ZITADEL_ENDPOINTS.setPassword,
        400,
        'invalid_argument Password is invalid (COMMAND-3M0fs)',
      );
    }
    this.write(`SetPassword:${id}`);
    m.password = next;
  }
  async registerTotp(id: string): Promise<{ uri: string; secret: string }> {
    await Promise.resolve();
    const m = this.own(id);
    if (m.app === 'ready') {
      throw new ZitadelHttpError(
        ZITADEL_ENDPOINTS.registerTotp,
        409,
        'already_exists Multifactor OTP (OneTimePassword) is already set up (COMMAND-do9se)',
      );
    }
    this.write(`RegisterTOTP:${id}`);
    m.app = 'pending';
    return { uri: `otpauth://totp/BOS:${id}?secret=FAKESECRET`, secret: 'FAKESECRET' };
  }
  async verifyTotp(id: string, code: string): Promise<void> {
    await Promise.resolve();
    const m = this.own(id);
    if (m.app !== 'pending' || code !== '123456') {
      throw new ZitadelHttpError(
        ZITADEL_ENDPOINTS.verifyTotpRegistration,
        400,
        'invalid_argument Code is invalid (EVENT-8isk2)',
      );
    }
    this.write(`VerifyTOTPRegistration:${id}`);
    m.app = 'ready';
    const hold = this.holdVerifyAnswer;
    this.holdVerifyAnswer = null;
    if (hold) await hold;
  }
  async removeTotp(id: string): Promise<void> {
    await Promise.resolve();
    const m = this.own(id);
    if (m.app === null) {
      throw new ZitadelHttpError(
        ZITADEL_ENDPOINTS.removeTotp,
        404,
        'not_found (COMMAND-Hd9sd)',
        'not_found',
      );
    }
    this.write(`RemoveTOTP:${id}`);
    m.app = null;
  }
  async removeSecurityKey(id: string, keyId: string): Promise<void> {
    await Promise.resolve();
    const m = this.own(id);
    if (!m.securityKeys.some((k) => k.id === keyId)) {
      throw new ZitadelHttpError(ZITADEL_ENDPOINTS.removeU2f, 404, 'not_found', 'not_found');
    }
    this.write(`RemoveU2F:${id}:${keyId}`);
    m.securityKeys = m.securityKeys.filter((k) => k.id !== keyId);
  }
  async removePasskey(id: string, passkeyId: string): Promise<void> {
    await Promise.resolve();
    const m = this.own(id);
    if (!m.passkeys.some((k) => k.id === passkeyId)) {
      throw new ZitadelHttpError(ZITADEL_ENDPOINTS.removePasskey, 404, 'not_found', 'not_found');
    }
    this.write(`RemovePasskey:${id}:${passkeyId}`);
    m.passkeys = m.passkeys.filter((k) => k.id !== passkeyId);
  }
  sendPasswordReset(id: string): Promise<void> {
    this.write(`PasswordReset:${id}`);
    return Promise.resolve();
  }

  asClient(): ZitadelAdminClient {
    return this as unknown as ZitadelAdminClient;
  }
}

/** One person's sign-in methods in FakeZitadel. `app` is the authenticator app: none, started, or verified. */
export interface FakeSignInMethods {
  password: string | null;
  app: 'pending' | 'ready' | null;
  securityKeys: NamedKey[];
  passkeys: NamedKey[];
  otherOneTimeCodes: number;
}

export function emptySignInMethods(): FakeSignInMethods {
  return { password: null, app: null, securityKeys: [], passkeys: [], otherOneTimeCodes: 0 };
}

/**
 * Mirrors ZITADEL v4.20.1 state-change preconditions:
 *   - lockUser: accepted only when active or invited (not already locked or inactive)
 *   - unlockUser: accepted only when locked
 *   - reactivateUser: accepted only when inactive and not locked
 *   - deactivateUser: accepted when active or locked (refused for invited or already deactivated)
 */
export function applyZitadelStatusTransition(
  user: ZitadelUser | undefined,
  action: 'lock' | 'unlock' | 'deactivate' | 'reactivate',
): void {
  const locked = user?.locked === true;
  switch (action) {
    case 'lock':
      if (!user || locked || (user.status !== 'active' && user.status !== 'invited')) {
        throw new ZitadelHttpError('/LockUser', 400, 'failed_precondition');
      }
      Object.assign(user, { status: 'inactive', locked: true });
      return;
    case 'unlock':
      if (!user || !locked) {
        throw new ZitadelHttpError('/UnlockUser', 400, 'failed_precondition');
      }
      Object.assign(user, { status: 'active', locked: false });
      return;
    case 'reactivate':
      if (!user || user.status !== 'inactive' || locked) {
        throw new ZitadelHttpError('/ReactivateUser', 400, 'failed_precondition');
      }
      Object.assign(user, { status: 'active', locked: false });
      return;
    case 'deactivate':
      if (!user || (user.status !== 'active' && !locked)) {
        throw new ZitadelHttpError('/DeactivateUser', 400, 'failed_precondition');
      }
      Object.assign(user, { status: 'inactive', locked: false });
      return;
  }
}

export function fakeQueue() {
  const added: { name: string; data: unknown }[] = [];
  return {
    added,
    add(name: string, data: unknown) {
      added.push({ name, data });
      return Promise.resolve({ id: String(added.length) });
    },
  };
}

export function zUser(id: string, over: Partial<ZitadelUser> = {}): ZitadelUser {
  return {
    id,
    orgId: STAFF_ZORG,
    email: `${id}@techrida.test`,
    displayName: `User ${id}`,
    status: 'active',
    createdAt: null,
    ...over,
  };
}
