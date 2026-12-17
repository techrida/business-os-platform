import type { ProvisionApi, ProvisionState, StateStore } from './provision-tenant.js';
import type {
  AuthorizationInfo,
  GrantInfo,
  HumanSpec,
  OrgLoginPolicyPatch,
  UserInfo,
} from './zitadel-client.js';

export interface FakeApi extends ProvisionApi {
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

export function fakeApi(): FakeApi {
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

export interface MemoryState extends StateStore {
  snapshots: ProvisionState[];
  current(): ProvisionState | undefined;
}

export function memoryState(): MemoryState {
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
