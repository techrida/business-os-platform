import { describe, expect, it } from 'vitest';

import { PORTAL_ROLE_KEYS } from '@bos/contracts';

import { FIRST_ADMIN_ROLE, STAFF_LOGIN_POLICY } from './bootstrap-prod.js';
import { FOUNDER_ORG_ROLE } from './index.js';
import {
  PROVISION_STEPS,
  TENANT_STAFF_ROLES,
  defaultStatePath,
  entityCodeFor,
  parseProvisionArgs,
  provisionTenant,
  ProvisionStateMismatchError,
  ProvisionStepError,
  staffOrgName,
  tenantSlug,
  type ProvisionApi,
  type ProvisionDeps,
  type ProvisionInput,
  type ProvisionStep,
  type ProvisionStore,
  type ProvisionState,
  type StateStore,
} from './provision-tenant.js';
import type {
  AuthorizationInfo,
  GrantInfo,
  HumanSpec,
  OrgLoginPolicyPatch,
  UserInfo,
} from './zitadel-client.js';

interface FakeApi extends ProvisionApi {
  orgs: Map<string, string>;
  grants: Map<string, string[]>;
  users: Map<string, { id: string; verified: boolean; password?: string }>;
  auths: Map<string, { id: string; roleKeys: string[] }>;
  members: Map<string, string[]>;
  policies: Map<string, Readonly<OrgLoginPolicyPatch>>;
  invites: { userId: string; loginOrigin: string }[];
  writes: number;
  failOnce(method: keyof ProvisionApi): void;
}

const key = (left: string, right: string): string => `${left}\u0000${right}`;

function fakeApi(): FakeApi {
  let orgSeq = 0;
  let userSeq = 0;
  let authSeq = 0;
  const failures = new Set<keyof ProvisionApi>();
  const runFail = (method: keyof ProvisionApi): void => {
    if (failures.has(method)) {
      failures.delete(method);
      throw new Error(`fake ${method} failed`);
    }
  };
  const userInfo = (user: { id: string; verified: boolean }, username: string): UserInfo => ({
    id: user.id,
    preferredLoginName: username,
    hasSecret: false,
    kind: 'human',
    emailVerified: user.verified,
  });
  const api: FakeApi = {
    orgs: new Map<string, string>(),
    grants: new Map<string, string[]>(),
    users: new Map<string, { id: string; verified: boolean; password?: string }>(),
    auths: new Map<string, { id: string; roleKeys: string[] }>(),
    members: new Map<string, string[]>(),
    policies: new Map<string, Readonly<OrgLoginPolicyPatch>>(),
    invites: [],
    writes: 0,
    failOnce(method) {
      failures.add(method);
    },
    findOrgByName(name) {
      return Promise.resolve(api.orgs.get(name));
    },
    createOrg(name) {
      runFail('createOrg');
      const id = `org-${String(++orgSeq)}`;
      api.orgs.set(name, id);
      api.writes += 1;
      return Promise.resolve(id);
    },
    listProjectGrants(_projectId): Promise<GrantInfo[]> {
      return Promise.resolve(
        [...api.grants.entries()].map(([grantedOrgId, roleKeys]) => ({
          grantedOrgId,
          roleKeys: [...roleKeys],
        })),
      );
    },
    createProjectGrant(_projectId, orgId, roleKeys) {
      runFail('createProjectGrant');
      api.grants.set(orgId, [...roleKeys]);
      api.writes += 1;
      return Promise.resolve();
    },
    updateProjectGrant(_projectId, orgId, roleKeys) {
      runFail('updateProjectGrant');
      api.grants.set(orgId, [...roleKeys]);
      api.writes += 1;
      return Promise.resolve();
    },
    ensureOrgLoginPolicy(orgId, patch) {
      runFail('ensureOrgLoginPolicy');
      api.policies.set(orgId, { ...patch });
      api.writes += 1;
      return Promise.resolve(true);
    },
    findUser(orgId, username) {
      const user = api.users.get(key(orgId, username));
      return Promise.resolve(user ? userInfo(user, username) : undefined);
    },
    createHumanUser(spec: HumanSpec) {
      runFail('createHumanUser');
      const user = {
        id: `user-${String(++userSeq)}`,
        verified: true,
        password: spec.password,
      };
      api.users.set(key(spec.orgId, spec.username), user);
      api.writes += 1;
      return Promise.resolve(userInfo(user, spec.username));
    },
    createInvitedHuman(spec) {
      runFail('createInvitedHuman');
      const user = { id: `user-${String(++userSeq)}`, verified: false };
      api.users.set(key(spec.orgId, spec.email), user);
      api.writes += 1;
      return Promise.resolve(user.id);
    },
    findAuthorization(userId, _projectId): Promise<AuthorizationInfo | undefined> {
      const auth = api.auths.get(userId);
      return Promise.resolve(auth ? { id: auth.id, roleKeys: [...auth.roleKeys] } : undefined);
    },
    createAuthorization(userId, _projectId, _orgId, roleKeys) {
      runFail('createAuthorization');
      api.auths.set(userId, { id: `auth-${String(++authSeq)}`, roleKeys: [...roleKeys] });
      api.writes += 1;
      return Promise.resolve();
    },
    updateAuthorization(authorizationId, roleKeys) {
      runFail('updateAuthorization');
      for (const auth of api.auths.values()) {
        if (auth.id === authorizationId) auth.roleKeys = [...roleKeys];
      }
      api.writes += 1;
      return Promise.resolve();
    },
    listOrgMemberRoles(orgId, userId) {
      const roles = api.members.get(key(orgId, userId));
      return Promise.resolve(roles ? [...roles] : undefined);
    },
    addOrgMember(orgId, userId, roles) {
      runFail('addOrgMember');
      api.members.set(key(orgId, userId), [...roles]);
      api.writes += 1;
      return Promise.resolve();
    },
    sendInviteCode(userId, loginOrigin) {
      runFail('sendInviteCode');
      api.invites.push({ userId, loginOrigin });
      api.writes += 1;
      return Promise.resolve();
    },
  };
  return api;
}

interface FakeStore extends ProvisionStore {
  tenants: Set<string>;
  entities: Map<string, string>;
  idpOrgs: Map<string, { tenantId: string; kind: string }>;
  kernel: Set<string>;
  events: {
    tenantId: string;
    organizationId: string;
    after: Readonly<Record<string, string>>;
    correlationId: string;
  }[];
  smokeProblems: string[];
  writes: number;
  tenantIds: string[];
}

function fakeStore(): FakeStore {
  const store: FakeStore = {
    tenants: new Set<string>(),
    entities: new Map<string, string>(),
    idpOrgs: new Map<string, { tenantId: string; kind: string }>(),
    kernel: new Set<string>(),
    events: [],
    smokeProblems: [],
    writes: 0,
    tenantIds: [],
    upsertTenancy(seed, _correlationId) {
      if (!seed.tenantId) return Promise.reject(new Error('fake store: tenantId required'));
      let added = 0;
      store.tenantIds.push(seed.tenantId);
      if (!store.tenants.has(seed.tenantId)) {
        store.tenants.add(seed.tenantId);
        added += 1;
      }
      if (!store.entities.has(seed.tenantId)) {
        store.entities.set(seed.tenantId, `entity-${seed.tenantId}`);
        added += 1;
      }
      for (const org of seed.idpOrgs) {
        if (!store.idpOrgs.has(org.zitadelOrgId)) {
          store.idpOrgs.set(org.zitadelOrgId, { tenantId: seed.tenantId, kind: org.kind });
          added += 1;
        }
      }
      if (added > 0) store.writes += 1;
      return Promise.resolve(added);
    },
    seedKernel(zitadelOrgId, _correlationId) {
      const org = store.idpOrgs.get(zitadelOrgId);
      if (!org) return Promise.reject(new Error(`fake store: unknown org ${zitadelOrgId}`));
      if (store.kernel.has(org.tenantId)) return Promise.resolve(0);
      store.kernel.add(org.tenantId);
      store.writes += 1;
      return Promise.resolve(1);
    },
    idpOrgOwner(zitadelOrgId) {
      return Promise.resolve(store.idpOrgs.get(zitadelOrgId));
    },
    staffOrgOf(tenantId) {
      for (const [zitadelOrgId, org] of store.idpOrgs) {
        if (org.tenantId === tenantId && org.kind === 'staff') return Promise.resolve(zitadelOrgId);
      }
      return Promise.resolve(undefined);
    },
    defaultEntityId(tenantId) {
      return Promise.resolve(store.entities.get(tenantId));
    },
    smoke(_tenantId) {
      return Promise.resolve([...store.smokeProblems]);
    },
    recordProvisioned(tenantId, organizationId, after, correlationId) {
      if (store.events.some((event) => event.tenantId === tenantId)) return Promise.resolve(false);
      store.events.push({ tenantId, organizationId, after, correlationId });
      store.writes += 1;
      return Promise.resolve(true);
    },
  };
  return store;
}

interface MemoryState extends StateStore {
  snapshots: ProvisionState[];
  current(): ProvisionState | undefined;
}

function memoryState(): MemoryState {
  let value: ProvisionState | undefined;
  const snapshots: ProvisionState[] = [];
  return {
    snapshots,
    read() {
      return Promise.resolve(value === undefined ? undefined : structuredClone(value));
    },
    write(state) {
      const copy = structuredClone(state);
      snapshots.push(copy);
      value = structuredClone(copy);
      return Promise.resolve();
    },
    current() {
      return value === undefined ? undefined : structuredClone(value);
    },
  };
}

const BASE_INPUT: ProvisionInput = {
  name: 'Acme',
  adminEmail: 'owner@acme.test',
  adminGivenName: 'Owner',
  adminFamilyName: 'Admin',
};

interface SetupOptions {
  input?: Partial<ProvisionInput>;
  beforeStep?: (step: ProvisionStep) => void | Promise<void>;
}

function setup(options: SetupOptions = {}) {
  const api = fakeApi();
  const store = fakeStore();
  const state = memoryState();
  const logs: string[] = [];
  const input: ProvisionInput = { ...BASE_INPUT, ...(options.input ?? {}) };
  const deps: ProvisionDeps = {
    api,
    store,
    state,
    projectId: 'p1',
    loginOrigin: 'https://auth.example.com',
    correlationId: 'corr-1',
    log: (line) => logs.push(line),
    ...(options.beforeStep ? { beforeStep: options.beforeStep } : {}),
  };
  return { api, store, state, logs, input, deps };
}

describe('provision-tenant', () => {
  it("the steps are the ledger's, in order", () => {
    expect(PROVISION_STEPS).toEqual([
      'tenant',
      'legal_entity',
      'zitadel_org',
      'roles',
      'workflows',
      'number_series',
      'tax_codes',
      'peg_rate',
      'admin_invite',
      'smoke',
    ]);
    expect(TENANT_STAFF_ROLES).toContain('founder');
    for (const role of PORTAL_ROLE_KEYS) {
      expect(TENANT_STAFF_ROLES).not.toContain(role);
    }
  });

  it('names come from the company name', () => {
    expect(tenantSlug('Sideline Ventures')).toBe('sideline-ventures');
    expect(tenantSlug('  ACME & Co. ')).toBe('acme-co');
    expect(tenantSlug('!!!')).toBe('company');
    expect(entityCodeFor('Sideline Ventures')).toBe('SV');
    expect(entityCodeFor('Acme')).toBe('ACM');
    expect(entityCodeFor('Big Blue Sky Data Labs')).toBe('BBSD');
    expect(entityCodeFor('X')).toBe('CO');
    expect(staffOrgName('Acme')).toBe('Acme Staff');
    expect(defaultStatePath('/r', 'Acme')).toBe('/r/provision-acme.json');
  });

  it('arguments are checked before anything runs', () => {
    expect(parseProvisionArgs([])).toEqual({ error: '--name and --admin-email are required' });
    expect(parseProvisionArgs(['--name', 'A', '--admin-email', 'x@y.co'])).toEqual({
      error: '--name must be 2 to 100 characters',
    });
    expect(parseProvisionArgs(['--name', 'Acme', '--admin-email', 'nope'])).toEqual({
      error: '--admin-email is not an email address',
    });
    expect(
      parseProvisionArgs(['--name', 'Acme', '--name', 'B', '--admin-email', 'x@y.co']),
    ).toEqual({ error: '--name given twice' });
    expect(parseProvisionArgs(['--bogus'])).toEqual({ error: 'unknown argument --bogus' });
    expect(parseProvisionArgs(['--name', ' Acme ', '--admin-email', 'X@Y.CO'])).toEqual({
      name: 'Acme',
      adminEmail: 'x@y.co',
      statePath: undefined,
      adminGivenName: undefined,
      adminFamilyName: undefined,
    });
  });

  it('a first run does every step in order and saves after each', async () => {
    const { api, store, state, input, deps } = setup();
    const result = await provisionTenant(deps, input);

    expect(result.ran).toEqual([
      'tenant',
      'legal_entity',
      'zitadel_org',
      'roles',
      'number_series',
      'admin_invite',
      'smoke',
    ]);
    expect(result.organizationId).toBe(store.entities.get(result.tenantId));
    expect(result.zitadelOrgId).toBe(api.orgs.get('Acme Staff'));
    expect(state.current()?.steps).toEqual({
      tenant: 'done',
      legal_entity: 'done',
      zitadel_org: 'done',
      roles: 'done',
      workflows: 'done',
      number_series: 'done',
      tax_codes: 'done',
      peg_rate: 'done',
      admin_invite: 'done',
      smoke: 'done',
    });
    expect(state.snapshots[0]?.tenantId).toBe(result.tenantId);
    expect(state.snapshots[0]?.steps).toEqual({ tenant: 'done' });
    expect(store.tenantIds.every((id) => id === result.tenantId)).toBe(true);
    expect(api.invites).toHaveLength(1);
    expect(api.invites[0]?.loginOrigin).toBe(deps.loginOrigin);
  });

  it('a second run writes nothing', async () => {
    const { api, store, input, deps } = setup();
    await provisionTenant(deps, input);
    const apiWrites = api.writes;
    const storeWrites = store.writes;
    const invites = api.invites.length;

    const second = await provisionTenant(deps, input);

    expect(second.ran).toEqual([]);
    expect(api.writes).toBe(apiWrites);
    expect(store.writes).toBe(storeWrites);
    expect(api.invites).toHaveLength(invites);
  });

  it.each([
    'tenant',
    'legal_entity',
    'zitadel_org',
    'roles',
    'number_series',
    'admin_invite',
    'smoke',
  ] as const)('a forced failure at any step is repaired by running again (%s)', async (step) => {
    const ctx = setup({
      beforeStep: (current) => {
        if (current === step) throw new Error('forced');
      },
    });
    let error: unknown;
    try {
      await provisionTenant(ctx.deps, ctx.input);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ProvisionStepError);
    const stepError = error as ProvisionStepError;
    expect(stepError.step).toBe(step);
    expect(stepError.message).toBe('forced');

    const stepIndex = PROVISION_STEPS.indexOf(step);
    const saved = ctx.state.current();
    if (stepIndex > 0) expect(saved).toBeDefined();
    expect(saved?.steps[step]).toBeUndefined();
    for (const earlier of PROVISION_STEPS.slice(0, stepIndex)) {
      expect(saved?.steps[earlier]).toBe('done');
    }

    const { beforeStep: _beforeStep, ...retryDeps } = ctx.deps;
    await provisionTenant(retryDeps, ctx.input);

    expect(ctx.api.orgs.size).toBe(1);
    expect(ctx.api.orgs.has('Acme Staff')).toBe(true);
    expect(ctx.api.grants.size).toBe(1);
    expect(ctx.api.users.size).toBe(1);
    expect(ctx.api.auths.size).toBe(1);
    expect([...ctx.api.auths.values()][0]?.roleKeys).toEqual(['founder']);
    expect(ctx.store.tenants.size).toBe(1);
    expect(ctx.store.events).toHaveLength(1);
  });

  it('a ZITADEL failure in the middle of a step leaves it to redo', async () => {
    const ctx = setup();
    ctx.api.failOnce('createProjectGrant');
    let error: unknown;
    try {
      await provisionTenant(ctx.deps, ctx.input);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ProvisionStepError);
    expect((error as ProvisionStepError).step).toBe('zitadel_org');

    const second = await provisionTenant(ctx.deps, ctx.input);

    expect(second.ran).toEqual(['zitadel_org', 'roles', 'number_series', 'admin_invite', 'smoke']);
    expect(ctx.api.orgs.size).toBe(1);
    expect(ctx.api.grants.size).toBe(1);
  });

  it('an organisation of another company is refused, never adopted', async () => {
    const ctx = setup();
    ctx.api.orgs.set('Acme Staff', 'org-other');
    ctx.store.idpOrgs.set('org-other', { tenantId: 't-other', kind: 'staff' });
    let error: unknown;
    try {
      await provisionTenant(ctx.deps, ctx.input);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ProvisionStepError);
    expect((error as ProvisionStepError).step).toBe('tenant');
    expect((error as ProvisionStepError).message).toContain('already belongs to tenant t-other');
    expect(ctx.api.writes).toBe(0);
    expect(ctx.store.writes).toBe(0);
    expect(ctx.api.auths.size).toBe(0);

    const second = setup();
    second.api.orgs.set('Acme Staff', 'org-other');
    second.store.idpOrgs.set('org-other', { tenantId: 't-other', kind: 'customer' });
    await second.state.write({
      name: 'Acme',
      adminEmail: 'owner@acme.test',
      tenantId: 't-new',
      steps: { tenant: 'done', legal_entity: 'done' },
    });
    let secondError: unknown;
    try {
      await provisionTenant(second.deps, second.input);
    } catch (caught) {
      secondError = caught;
    }
    expect(secondError).toBeInstanceOf(ProvisionStepError);
    expect((secondError as ProvisionStepError).step).toBe('zitadel_org');
    expect((secondError as ProvisionStepError).message).toContain(
      'already belongs to another company',
    );
    expect(second.api.writes).toBe(0);
  });

  it('the first administrator gets founder, org owner and an invitation, never more', async () => {
    const ctx = setup();
    await provisionTenant(ctx.deps, ctx.input);

    const user = [...ctx.api.users.values()][0];
    expect(user).toBeDefined();
    const userId = user?.id ?? '';
    expect(ctx.api.auths.size).toBe(1);
    expect(ctx.api.auths.get(userId)?.roleKeys).toEqual([FIRST_ADMIN_ROLE]);
    expect(ctx.api.members.size).toBe(1);
    expect([...ctx.api.members.values()][0]).toEqual([FOUNDER_ORG_ROLE]);
    expect(user?.verified).toBe(false);
    expect(user?.password).toBeUndefined();
    const orgId = ctx.api.orgs.get('Acme Staff') ?? '';
    expect(ctx.api.policies.get(orgId)).toEqual(STAFF_LOGIN_POLICY);
    expect(ctx.api.grants.get(orgId)).toEqual([...TENANT_STAFF_ROLES]);
    expect(ctx.api.invites).toHaveLength(1);
    expect(ctx.api.invites[0]?.userId).toBe(userId);
  });

  it('a state file of another company is refused', async () => {
    const ctx = setup();
    await ctx.state.write({
      name: 'Other',
      adminEmail: ctx.input.adminEmail,
      tenantId: null,
      steps: {},
    });

    await expect(provisionTenant(ctx.deps, ctx.input)).rejects.toBeInstanceOf(
      ProvisionStateMismatchError,
    );
    expect(ctx.api.writes).toBe(0);
    expect(ctx.store.writes).toBe(0);
  });

  it('the dev administrator is created with a password, not invited', async () => {
    const ctx = setup({
      input: { devAdmin: { username: 'founder2', password: 'x' } },
    });
    await provisionTenant(ctx.deps, ctx.input);

    const user = [...ctx.api.users.values()][0];
    expect(user?.verified).toBe(true);
    expect(user?.password).toBe('x');
    expect(ctx.api.invites).toHaveLength(0);
    const userId = user?.id ?? '';
    expect(ctx.api.auths.get(userId)?.roleKeys).toEqual([FIRST_ADMIN_ROLE]);
  });
});
