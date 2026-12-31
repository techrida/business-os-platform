import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import * as bootstrapProd from './bootstrap-prod.js';
import {
  DEV_PARTY_CODES,
  FIRST_ADMIN_IAM_ROLE,
  FIRST_ADMIN_ROLE,
  PROD_WEBHOOK_URL,
  STAFF_LOGIN_POLICY,
  assertProdTarget,
  finalizeProdBootstrap,
  main,
  passwordProblem,
  runProdBootstrap,
  type DevResidue,
  type ProdApi,
  type ProdBootstrapDeps,
  type ProdStore,
} from './bootstrap-prod.js';
import {
  API_ENV_FILE,
  BOOTSTRAP_SA_USER,
  FOUNDER_ORG_ROLE,
  LOADTEST_USER,
  PORTAL_APP_NAME,
  PORTAL_ENV_FILE,
  WORKSPACE_ENV_FILE,
  PROVISIONER_IAM_ROLES,
  PROVISIONER_ROLES,
  PROVISIONER_USER,
  type TenancySeed,
} from './index.js';
import { DevDir, parseEnv, renderEnv, type DevFiles } from './outputs.js';
import {
  APP_NAME,
  DEMO_STAFF_PERSONA_KEYS,
  EXTRA_CUSTOMERS,
  EXTRA_VENDORS,
  ORG_NAMES,
  PROJECT_ROLES,
  personaUsername,
} from './personas.js';
import {
  MESSAGE_FOOTER,
  MESSAGE_TEXT_TYPES,
  ZitadelError,
  type AppInfo,
  type AuthorizationInfo,
  type CreatedPat,
  type CreatedTarget,
  type ExecutionCondition,
  type HumanSpec,
  type LoginPolicy,
  type MachineSpec,
  type OidcAppSpec,
  type OidcSettings,
  type OrgLoginPolicyPatch,
  type PatInfo,
  type ProjectInfo,
  type SecondFactorType,
  type SmtpSender,
  type SmtpSenderResult,
  type TargetInfo,
  type TargetSpec,
  type UserInfo,
  type UploadFile,
} from './zitadel-client.js';

const NOW = new Date('2026-11-30T10:00:00Z');
const STAFF = 'staff-org';
const ADMIN_USERNAME = 'bootstrap-admin@bos.techrida.com';
const ADMIN_PASSWORD = 'Strong-Passw0rd!';
const ADMIN_EMAIL = 'kuu@techrida.com';
const STATE_FILE = 'bootstrap-prod.state';
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** An org's own login policy. A custom one is a copy of the instance policy taken when it was created. */
interface FakeOrgPolicy {
  forceMfa: boolean;
  allowRegister: boolean;
  mfaInitSkipLifetime: string | undefined;
  privateReset: boolean;
  secondFactors: string[];
  defaultRedirectUri?: string;
}
type FakeUser = UserInfo & { orgId: string; username: string };

/** In-memory ZITADEL: every write counts as a mutation, so a second run can prove it wrote nothing. */
class FakeProdZitadel implements ProdApi {
  mutations = 0;
  readonly passwords = new Map<string, string>();
  readonly deactivated = new Set<string>();
  /** Users whose deactivation ZITADEL accepts but never shows (state stays active). */
  readonly stuckActive = new Set<string>();
  readonly removedPats: string[] = [];
  /** The user admin.pat authenticates as. */
  patOwner: string | undefined;
  /** HTTP status removePat fails with, to mimic a deactivated caller. */
  removePatStatus: number | undefined;
  readonly members = new Map<string, string[]>();
  readonly iamMembers = new Map<string, string[]>();
  readonly pats = new Map<string, PatInfo[]>();
  /** PAT values ZITADEL accepts, and whom each one authenticates as. */
  readonly tokenOwners = new Map<string, { userId: string; tokenId: string }>();
  readonly targets: TargetInfo[] = [];
  readonly apps = new Map<string, AppInfo>();
  loginPolicy: LoginPolicy = { forceMfa: false };
  oidc: OidcSettings = { accessTokenLifetime: '43200s' };
  /** The instance's custom footer per notification message type (one language stands for all). */
  readonly messageFooters = new Map<string, string>();
  readonly secondFactors = new Set<string>();
  /** The instance loginV2 feature as GetInstanceFeatures reports it (inherited values included). */
  loginV2: { required: boolean; baseUri?: string } = { required: false };
  /** Custom org login policies; an org without one inherits the instance policy. */
  readonly orgPolicies = new Map<string, FakeOrgPolicy>();
  private readonly orgs = new Map<string, string>();
  private readonly users = new Map<string, FakeUser>();
  private readonly auths = new Map<string, AuthorizationInfo>();
  private readonly roles = new Set<string>();
  private project: (ProjectInfo & { owner: string }) | undefined;
  private passwordReset = false;
  private seq = 0;

  private id(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }
  private mutate(): void {
    this.mutations += 1;
  }
  /**
   * A user from before this run, reported as ListUsers does: an active human with its login name as a verified
   * email unless `extra` says otherwise. `missing` drops fields ZITADEL might not report.
   */
  preexisting(
    orgId: string,
    username: string,
    extra: Partial<UserInfo> = {},
    missing: readonly ('kind' | 'state' | 'email' | 'emailVerified')[] = [],
  ): string {
    const id = this.id('user');
    const user: FakeUser = {
      id,
      preferredLoginName: username,
      hasSecret: false,
      kind: 'human',
      state: 'USER_STATE_ACTIVE',
      email: username,
      emailVerified: true,
      ...extra,
      orgId,
      username,
    };
    if (user.kind === 'machine' && !('email' in extra)) {
      delete user.email;
      delete user.emailVerified;
    }
    for (const field of missing) delete user[field];
    this.users.set(id, user);
    return id;
  }
  private copyInstancePolicy(): FakeOrgPolicy {
    return {
      forceMfa: this.loginPolicy['forceMfa'] === true,
      allowRegister: false,
      mfaInitSkipLifetime: this.loginPolicy['mfaInitSkipLifetime'],
      privateReset: false,
      secondFactors: [...this.secondFactors],
    };
  }
  preexistingOrg(name: string): void {
    this.orgs.set(name, this.id('org'));
  }
  userIdOf(username: string): string {
    const user = [...this.users.values()].find((u) => u.username === username);
    if (!user) throw new Error(`no user ${username}`);
    return user.id;
  }
  rename(userId: string, username: string): void {
    const user = this.users.get(userId);
    if (user) user.username = username;
  }
  remove(userId: string): void {
    this.users.delete(userId);
  }
  private reported(user: FakeUser): UserInfo {
    // Like ListUsers: the state follows deactivation.
    return this.deactivated.has(user.id) && !this.stuckActive.has(user.id)
      ? { ...user, state: 'USER_STATE_INACTIVE' }
      : { ...user };
  }

  getDefaultOrgId(): Promise<string> {
    return Promise.resolve(STAFF);
  }
  findOrgByName(name: string): Promise<string | undefined> {
    return Promise.resolve(this.orgs.get(name));
  }
  findProject(owner: string): Promise<ProjectInfo | undefined> {
    return Promise.resolve(this.project?.owner === owner ? this.project : undefined);
  }
  createProject(owner: string): Promise<string> {
    this.mutate();
    const id = this.id('project');
    this.project = { id, owner, projectRoleAssertion: true, authorizationRequired: true };
    return Promise.resolve(id);
  }
  enableRoleAssertion(): Promise<void> {
    this.mutate();
    return Promise.resolve();
  }
  enableAuthorizationRequired(): Promise<void> {
    this.mutate();
    return Promise.resolve();
  }
  listProjectRoles(): Promise<string[]> {
    return Promise.resolve([...this.roles]);
  }
  addProjectRole(_p: string, key: string): Promise<void> {
    this.mutate();
    this.roles.add(key);
    return Promise.resolve();
  }
  findOidcApp(_p: string, name: string): Promise<AppInfo | undefined> {
    const app = this.apps.get(name);
    return Promise.resolve(app && { ...app });
  }
  createOidcApp(_p: string, spec: OidcAppSpec): Promise<AppInfo & { clientSecret: string }> {
    this.mutate();
    const n = this.apps.size + 1;
    const app: AppInfo = {
      id: this.id('app'),
      clientId: `client-${n}`,
      accessTokenType: 'OIDC_TOKEN_TYPE_JWT',
      authMethodType: 'OIDC_AUTH_METHOD_TYPE_BASIC',
      grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'],
      redirectUris: [...spec.redirectUris],
      postLogoutRedirectUris: [...spec.postLogoutRedirectUris],
      // Like the real client: development mode unless the spec turns it off.
      ...(spec.developmentMode === false ? {} : { developmentMode: true }),
    };
    this.apps.set(spec.name, app);
    this.appSecrets.set(app.id, `app-secret-${n}`);
    return Promise.resolve({ ...app, clientSecret: `app-secret-${n}` });
  }
  /** The secret ZITADEL holds for each app id (the last one created or generated). */
  readonly appSecrets = new Map<string, string>();
  secretsGenerated = 0;
  generateOidcClientSecret(_p: string, appId: string): Promise<string> {
    this.mutate();
    const secret = `regenerated-${(this.secretsGenerated += 1)}`;
    this.appSecrets.set(appId, secret);
    return Promise.resolve(secret);
  }
  setOidcAppSecretBasic(_p: string, appId: string): Promise<void> {
    this.mutate();
    for (const app of this.apps.values()) {
      if (app.id === appId) app.authMethodType = 'OIDC_AUTH_METHOD_TYPE_BASIC';
    }
    return Promise.resolve();
  }
  /** Every setOidcAppGrantTypes call, by app id. */
  readonly grantRepairs: string[] = [];
  setOidcAppGrantTypes(_p: string, appId: string): Promise<void> {
    this.mutate();
    this.grantRepairs.push(appId);
    for (const app of this.apps.values()) {
      if (app.id === appId)
        app.grantTypes = ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'];
    }
    return Promise.resolve();
  }
  setOidcAppRedirects(
    _p: string,
    appId: string,
    uris: Pick<OidcAppSpec, 'redirectUris' | 'postLogoutRedirectUris' | 'developmentMode'>,
  ): Promise<void> {
    this.mutate();
    for (const app of this.apps.values()) {
      if (app.id !== appId) continue;
      app.redirectUris = [...uris.redirectUris];
      app.postLogoutRedirectUris = [...uris.postLogoutRedirectUris];
      if (uris.developmentMode === false) delete app.developmentMode;
      if (uris.developmentMode === true) app.developmentMode = true;
    }
    return Promise.resolve();
  }
  findUser(orgId: string, username: string): Promise<UserInfo | undefined> {
    const user = [...this.users.values()].find((u) => u.orgId === orgId && u.username === username);
    return Promise.resolve(user && this.reported(user));
  }
  whoAmI(): Promise<UserInfo & { orgId: string }> {
    const user = this.patOwner === undefined ? undefined : this.users.get(this.patOwner);
    if (!user) return Promise.reject(new ZitadelError('/auth/v1/users/me', 401, 'unauthenticated'));
    return Promise.resolve({ ...this.reported(user), orgId: user.orgId });
  }
  findUserById(userId: string): Promise<UserInfo | undefined> {
    const user = this.users.get(userId);
    return Promise.resolve(user && this.reported(user));
  }
  createHumanUser(spec: HumanSpec): Promise<UserInfo> {
    this.mutate();
    const id = this.id('user');
    const user: FakeUser = {
      id,
      preferredLoginName: spec.username,
      hasSecret: false,
      kind: 'human',
      state: 'USER_STATE_ACTIVE',
      email: spec.email,
      orgId: spec.orgId,
      username: spec.username,
    };
    this.users.set(id, user);
    this.passwords.set(id, spec.password);
    return Promise.resolve(user);
  }
  createMachineUser(spec: MachineSpec): Promise<UserInfo> {
    this.mutate();
    const id = this.id('user');
    const user: FakeUser = {
      id,
      preferredLoginName: spec.username,
      hasSecret: false,
      kind: 'machine',
      state: 'USER_STATE_ACTIVE',
      orgId: spec.orgId,
      username: spec.username,
    };
    this.users.set(id, user);
    return Promise.resolve(user);
  }
  findAuthorization(userId: string): Promise<AuthorizationInfo | undefined> {
    return Promise.resolve(this.auths.get(userId));
  }
  createAuthorization(userId: string, _p: string, _o: string, roleKeys: string[]): Promise<void> {
    this.mutate();
    this.auths.set(userId, { id: this.id('auth'), roleKeys });
    return Promise.resolve();
  }
  updateAuthorization(id: string, roleKeys: string[]): Promise<void> {
    this.mutate();
    for (const a of this.auths.values()) if (a.id === id) a.roleKeys = roleKeys;
    return Promise.resolve();
  }
  listOrgMemberRoles(orgId: string, userId: string): Promise<string[] | undefined> {
    return Promise.resolve(this.members.get(`${orgId}:${userId}`));
  }
  addOrgMember(orgId: string, userId: string, roles: string[]): Promise<void> {
    this.mutate();
    this.members.set(`${orgId}:${userId}`, roles);
    return Promise.resolve();
  }
  listIamMembers(): Promise<{ userId: string; roles: string[] }[]> {
    return Promise.resolve([...this.iamMembers].map(([userId, roles]) => ({ userId, roles })));
  }
  listIamMemberRoles(userId: string): Promise<string[] | undefined> {
    return Promise.resolve(this.iamMembers.get(userId));
  }
  addIamMember(userId: string, roles: string[]): Promise<void> {
    this.mutate();
    this.iamMembers.set(userId, roles);
    return Promise.resolve();
  }
  ensureInstancePasswordReset(): Promise<boolean> {
    if (this.passwordReset) return Promise.resolve(false);
    this.mutate();
    this.passwordReset = true;
    return Promise.resolve(true);
  }
  ensureStaffLoginPolicy(orgId: string): Promise<boolean> {
    const policy = this.orgPolicies.get(orgId);
    if (policy?.privateReset) return Promise.resolve(false);
    this.mutate();
    this.orgPolicies.set(orgId, { ...(policy ?? this.copyInstancePolicy()), privateReset: true });
    return Promise.resolve(true);
  }
  ensureOrgLoginPolicy(orgId: string, patch: Readonly<OrgLoginPolicyPatch>): Promise<boolean> {
    const policy = this.orgPolicies.get(orgId);
    if (
      policy &&
      policy.forceMfa === patch.forceMfa &&
      policy.allowRegister === patch.allowRegister &&
      policy.mfaInitSkipLifetime === patch.mfaInitSkipLifetime &&
      (patch.defaultRedirectUri === undefined ||
        policy.defaultRedirectUri === patch.defaultRedirectUri)
    ) {
      return Promise.resolve(false);
    }
    this.mutate();
    this.orgPolicies.set(orgId, {
      ...(policy ?? this.copyInstancePolicy()),
      forceMfa: patch.forceMfa,
      allowRegister: patch.allowRegister,
      mfaInitSkipLifetime: patch.mfaInitSkipLifetime,
      ...(patch.defaultRedirectUri === undefined
        ? {}
        : { defaultRedirectUri: patch.defaultRedirectUri }),
    });
    return Promise.resolve(true);
  }
  addSecondFactor(type: SecondFactorType): Promise<boolean> {
    if (this.secondFactors.has(type)) return Promise.resolve(false);
    this.mutate();
    this.secondFactors.add(type);
    return Promise.resolve(true);
  }
  updateLoginPolicy(patch: LoginPolicy): Promise<boolean> {
    if (Object.entries(patch).every(([k, v]) => this.loginPolicy[k] === v))
      return Promise.resolve(false);
    this.mutate();
    this.loginPolicy = { ...this.loginPolicy, ...patch };
    return Promise.resolve(true);
  }
  updateOidcSettings(patch: OidcSettings): Promise<boolean> {
    if (Object.entries(patch).every(([k, v]) => this.oidc[k] === v)) return Promise.resolve(false);
    this.mutate();
    this.oidc = { ...this.oidc, ...patch };
    return Promise.resolve(true);
  }
  ensureMessageTexts(): Promise<string[]> {
    const missing = MESSAGE_TEXT_TYPES.filter((type) => !this.messageFooters.has(type));
    for (const type of missing) {
      this.mutate();
      this.messageFooters.set(type, MESSAGE_FOOTER);
    }
    return Promise.resolve(missing.map((type) => `${type}/en`));
  }
  labelPolicy: { logo?: string; active: boolean } = { active: false };
  ensureLabelPolicy(logo: UploadFile): Promise<string[]> {
    if (this.labelPolicy.active) return Promise.resolve([]);
    this.mutate();
    this.labelPolicy = { logo: logo.name, active: true };
    return Promise.resolve(['set the email colours', 'uploaded the email logo']);
  }
  /** The active SMTP provider's sender; undefined means no active SMTP provider. */
  smtp: { senderAddress: string; senderName: string } | undefined = {
    senderAddress: 'old-mailbox@techrida.com',
    senderName: 'Old name',
  };
  ensureSmtpSender(sender: SmtpSender): Promise<SmtpSenderResult> {
    if (!this.smtp) return Promise.resolve('no-active-smtp');
    const next = { ...this.smtp, ...sender };
    if (!next.senderAddress || !next.senderName) return Promise.resolve('missing-sender');
    if (
      next.senderAddress === this.smtp.senderAddress &&
      next.senderName === this.smtp.senderName
    ) {
      return Promise.resolve('unchanged');
    }
    this.mutate();
    this.smtp = next;
    return Promise.resolve('updated');
  }
  ensureLoginV2(baseUri: string): Promise<boolean> {
    if (this.loginV2.required && this.loginV2.baseUri === baseUri) return Promise.resolve(false);
    this.mutate();
    this.loginV2 = { required: true, baseUri };
    return Promise.resolve(true);
  }
  addPat(userId: string, expirationDate: string): Promise<CreatedPat> {
    this.mutate();
    const tokenId = this.id('pat');
    this.pats.set(userId, [...(this.pats.get(userId) ?? []), { id: tokenId, expirationDate }]);
    const token = `pat-token-secret-${tokenId}`;
    this.tokenOwners.set(token, { userId, tokenId });
    return Promise.resolve({ tokenId, token });
  }
  /** GET /auth/v1/users/me sent with `token` instead of admin.pat. */
  whoAmIWithToken(token: string): Promise<UserInfo & { orgId: string }> {
    const owner = this.tokenOwners.get(token);
    const user = owner === undefined ? undefined : this.users.get(owner.userId);
    if (!user) return Promise.reject(new ZitadelError('/auth/v1/users/me', 401, 'unauthenticated'));
    return Promise.resolve({ ...this.reported(user), orgId: user.orgId });
  }
  listAllPats(userId: string): Promise<PatInfo[]> {
    return this.listPats(userId);
  }
  listPats(userId: string): Promise<PatInfo[]> {
    return Promise.resolve(this.pats.get(userId) ?? []);
  }
  listTargets(): Promise<TargetInfo[]> {
    return Promise.resolve([...this.targets]);
  }
  createTarget(spec: TargetSpec): Promise<CreatedTarget> {
    this.mutate();
    const id = this.id('target');
    this.targets.push({ id, name: spec.name, endpoint: spec.endpoint });
    return Promise.resolve({ id, signingKey: `signing-secret-${id}` });
  }
  setUserEventExecution(): Promise<ExecutionCondition> {
    return Promise.resolve({ event: { group: 'user' } });
  }
  deactivateUser(userId: string): Promise<boolean> {
    if (this.deactivated.has(userId)) return Promise.resolve(false);
    this.mutate();
    this.deactivated.add(userId);
    return Promise.resolve(true);
  }
  removePat(userId: string, tokenId: string): Promise<void> {
    if (this.removePatStatus !== undefined) {
      return Promise.reject(new ZitadelError('/pats', this.removePatStatus, 'unauthenticated'));
    }
    this.mutate();
    this.removedPats.push(tokenId);
    for (const [token, owner] of this.tokenOwners) {
      if (owner.tokenId === tokenId) this.tokenOwners.delete(token);
    }
    this.pats.set(
      userId,
      (this.pats.get(userId) ?? []).filter((p) => p.id !== tokenId),
    );
    return Promise.resolve();
  }
}

class FakeProdStore implements ProdStore {
  residue: DevResidue = { devUserEmails: [], devPartyCodes: [] };
  readonly tenancies: TenancySeed[] = [];
  readonly kernelPersonas: unknown[] = [];
  private kernelRuns = 0;
  private last = '';
  findDevResidue(): Promise<DevResidue> {
    return Promise.resolve(this.residue);
  }
  upsertTenancy(seed: TenancySeed): Promise<number> {
    this.tenancies.push(seed);
    const json = JSON.stringify(seed);
    const changed = json === this.last ? 0 : 1 + seed.idpOrgs.length;
    this.last = json;
    return Promise.resolve(changed);
  }
  seedKernel(_org: string, _c: string, ...rest: unknown[]): Promise<number> {
    this.kernelPersonas.push(rest[0]);
    this.kernelRuns += 1;
    return Promise.resolve(this.kernelRuns === 1 ? 7 : 0);
  }
}

class MemFiles implements DevFiles {
  readonly data = new Map<string, string>();
  read(name: string): Promise<string | undefined> {
    return Promise.resolve(this.data.get(name));
  }
  write(name: string, content: string): Promise<boolean> {
    if (this.data.get(name) === content) return Promise.resolve(false);
    this.data.set(name, content);
    return Promise.resolve(true);
  }
}

function setup(files: DevFiles = new MemFiles()) {
  const api = new FakeProdZitadel();
  api.preexisting(STAFF, ADMIN_USERNAME);
  api.preexisting(STAFF, BOOTSTRAP_SA_USER, { kind: 'machine' });
  api.pats.set(api.userIdOf(BOOTSTRAP_SA_USER), [{ id: 'sa-pat-1' }]);
  api.patOwner = api.userIdOf(BOOTSTRAP_SA_USER);
  const store = new FakeProdStore();
  const logs: string[] = [];
  const deps: ProdBootstrapDeps = {
    api,
    files,
    store,
    log: (line) => logs.push(line),
    issuer: 'https://auth.bos.techrida.com',
    workspaceUrl: 'https://app.bos.techrida.com',
    portalUrl: 'https://portal.bos.techrida.com',
    hostHeader: 'auth.bos.techrida.com',
    whoAmIWithToken: (token) => api.whoAmIWithToken(token),
    firstInstanceAdminUsername: ADMIN_USERNAME,
    firstAdmin: {
      email: ADMIN_EMAIL,
      givenName: 'Kuu',
      familyName: 'Admin',
      password: ADMIN_PASSWORD,
    },
    now: () => NOW,
  };
  return { api, files, store, logs, deps };
}

const target = {
  issuer: 'https://auth.bos.techrida.com',
  workspaceUrl: 'https://app.bos.techrida.com',
  portalUrl: 'https://portal.bos.techrida.com',
};

describe('assertProdTarget', () => {
  it('accepts https URLs on real hosts with a matching Host header', () => {
    expect(() =>
      assertProdTarget({ ...target, hostHeader: 'auth.bos.techrida.com' }),
    ).not.toThrow();
  });

  it.each([
    ['https://localhost', 'local'],
    ['https://auth.localhost', 'local'],
    ['https://127.0.0.1', 'local'],
    ['https://[::1]', 'local'],
    ['https://0.0.0.0', 'local'],
    ['https://auth.box.local', 'local'],
    ['http://auth.bos.techrida.com', 'https'],
    ['not a url', 'not a URL'],
  ])('refuses issuer %s', (issuer, message) => {
    expect(() => assertProdTarget({ ...target, issuer })).toThrow(message);
  });

  it('refuses a local or plain-http app or portal URL', () => {
    expect(() => assertProdTarget({ ...target, workspaceUrl: 'https://app.localhost' })).toThrow(
      /local/,
    );
    expect(() =>
      assertProdTarget({ ...target, portalUrl: 'http://portal.bos.techrida.com' }),
    ).toThrow(/https/);
  });

  it('refuses a Host header that is not the issuer host', () => {
    expect(() => assertProdTarget({ ...target, hostHeader: 'auth.localhost' })).toThrow(
      /ZITADEL_HOST_HEADER/,
    );
  });

  it('runProdBootstrap applies it before any ZITADEL call', async () => {
    const { api, deps } = setup();
    const { hostHeader: _unused, ...rest } = deps;
    await expect(runProdBootstrap({ ...rest, issuer: 'https://auth.localhost' })).rejects.toThrow(
      /local/,
    );
    expect(api.mutations).toBe(0);
  });
});

describe('dev data guards', () => {
  it.each([
    ORG_NAMES.customer,
    ORG_NAMES.vendor,
    ...EXTRA_CUSTOMERS.map((c) => c.orgName),
    ...EXTRA_VENDORS.map((v) => v.orgName),
  ])('refuses when the dev org %s exists in ZITADEL', async (org) => {
    const { api, deps } = setup();
    api.preexistingOrg(org);
    await expect(runProdBootstrap(deps)).rejects.toThrow(org);
    expect(api.mutations).toBe(0);
  });

  it.each([
    personaUsername('founder'),
    personaUsername('sales'),
    LOADTEST_USER,
    'bos-loadtest-approver',
    ...DEMO_STAFF_PERSONA_KEYS.map(personaUsername),
  ])('refuses when the dev user %s exists in the staff org', async (username) => {
    const { api, deps } = setup();
    api.preexisting(STAFF, username);
    await expect(runProdBootstrap(deps)).rejects.toThrow(username);
    expect(api.mutations).toBe(0);
  });

  it('refuses when Postgres holds a dev persona user', async () => {
    const { api, store, deps } = setup();
    store.residue = { devUserEmails: [personaUsername('founder')], devPartyCodes: [] };
    await expect(runProdBootstrap(deps)).rejects.toThrow(/database holds dev seed data/);
    expect(api.mutations).toBe(0);
    expect(store.tenancies).toHaveLength(0);
  });

  it.each(DEV_PARTY_CODES)('refuses when Postgres holds the dev party %s', async (code) => {
    const { api, store, deps } = setup();
    store.residue = { devUserEmails: [], devPartyCodes: [code] };
    await expect(runProdBootstrap(deps)).rejects.toThrow(code);
    expect(api.mutations).toBe(0);
  });
});

describe('first admin input', () => {
  it.each(['someone@dev.bos.test', 'root@admin.localhost', 'not-an-email'])(
    'refuses the email %s before any write',
    async (email) => {
      const { api, deps } = setup();
      await expect(
        runProdBootstrap({ ...deps, firstAdmin: { ...deps.firstAdmin!, email } }),
      ).rejects.toThrow(/first admin email/);
      expect(api.mutations).toBe(0);
    },
  );

  it('requires a strong password for a new admin, before any write', async () => {
    const { api, deps } = setup();
    await expect(
      runProdBootstrap({ ...deps, firstAdmin: { ...deps.firstAdmin!, password: 'weakpass' } }),
    ).rejects.toThrow(/password has/);
    await expect(
      runProdBootstrap({ ...deps, firstAdmin: { ...deps.firstAdmin!, password: '' } }),
    ).rejects.toThrow(/no password/);
    expect(api.mutations).toBe(0);
    expect(passwordProblem('Aa1!aaaa')).toBeUndefined();
    expect(passwordProblem('Aa1aaaaa')).toBe('no symbol');
  });
});

describe('runProdBootstrap', () => {
  it('sets the active SMTP sender from ZITADEL_SMTP_FROM and _FROM_NAME, and leaves it once it matches', async () => {
    const { api, deps } = setup();
    const withSender = {
      ...deps,
      smtpSender: { senderAddress: 'no-reply@techrida.com', senderName: 'Business OS' },
    };
    const first = await runProdBootstrap(withSender);
    expect(api.smtp).toEqual({ senderAddress: 'no-reply@techrida.com', senderName: 'Business OS' });
    expect(first.changes).toContain(
      'email sender: ZITADEL mail now comes from Business OS <no-reply@techrida.com>',
    );

    const mutations = api.mutations;
    const second = await runProdBootstrap(withSender);
    expect(second.changes.join('\n')).not.toContain('email sender');
    expect(api.mutations).toBe(mutations);
  });

  it('leaves the SMTP sender alone when ZITADEL_SMTP_FROM and _FROM_NAME are unset', async () => {
    const { api, deps } = setup();
    await runProdBootstrap(deps);
    expect(api.smtp?.senderAddress).toBe('old-mailbox@techrida.com');
  });

  it('warns and goes on when the sender would have no name', async () => {
    const { api, deps } = setup();
    api.smtp = { senderAddress: 'old-mailbox@techrida.com', senderName: '' };
    const result = await runProdBootstrap({
      ...deps,
      smtpSender: { senderAddress: 'no-reply@techrida.com' },
    });
    expect(result.warnings.join('\n')).toMatch(/ZITADEL_SMTP_FROM_NAME/);
    expect(api.smtp.senderAddress).toBe('old-mailbox@techrida.com');
  });

  it('warns when there is no active SMTP provider to give the sender to', async () => {
    const { api, deps } = setup();
    api.smtp = undefined;
    const result = await runProdBootstrap({
      ...deps,
      smtpSender: { senderAddress: 'no-reply@techrida.com' },
    });
    expect(result.warnings.join('\n')).toMatch(/no active SMTP provider/);
  });

  it('requires Login V2 on the auth host when the instance feature is missing, and leaves it once set (PROD-U18)', async () => {
    const { api, deps } = setup();
    const first = await runProdBootstrap(deps);
    expect(api.loginV2).toEqual({
      required: true,
      baseUri: 'https://auth.bos.techrida.com/ui/v2/login/',
    });
    expect(first.changes).toContain(
      'required Login V2 at https://auth.bos.techrida.com/ui/v2/login/ for the instance',
    );

    const mutations = api.mutations;
    const second = await runProdBootstrap(deps);
    expect(second.changes).not.toContain(
      'required Login V2 at https://auth.bos.techrida.com/ui/v2/login/ for the instance',
    );
    expect(api.mutations).toBe(mutations);
  });

  it('first run provisions the instance, the first admin and the tenancy; the second run changes nothing', async () => {
    const { api, store, files, deps } = setup();
    const first = await runProdBootstrap(deps);
    expect(first.warnings).toEqual([]);
    expect(first.changes.length).toBeGreaterThan(0);

    expect(api.loginPolicy['forceMfa']).toBe(true);
    expect(api.oidc['accessTokenLifetime']).toBe('900s');
    expect(Object.fromEntries(api.messageFooters)).toEqual(
      Object.fromEntries(MESSAGE_TEXT_TYPES.map((type) => [type, MESSAGE_FOOTER])),
    );
    expect(first.changes).toContain(
      `configured ${MESSAGE_TEXT_TYPES.length} notification message text(s)`,
    );
    expect(api.labelPolicy).toEqual({ logo: 'business-os-email-logo.png', active: true });
    expect(first.changes).toContain('email branding: uploaded the email logo');
    expect([...api.apps.keys()].sort()).toEqual([APP_NAME, PORTAL_APP_NAME].sort());
    expect(api.apps.get(APP_NAME)?.redirectUris).toEqual([
      'https://app.bos.techrida.com/auth/callback',
      'https://bos.techrida.com/mcp/callback',
    ]);
    expect(api.apps.get(PORTAL_APP_NAME)?.redirectUris).toEqual([
      'https://portal.bos.techrida.com/auth/callback',
    ]);
    expect(api.targets).toEqual([expect.objectContaining({ endpoint: PROD_WEBHOOK_URL })]);

    const adminId = api.userIdOf(ADMIN_EMAIL);
    expect(first.firstAdminUserId).toBe(adminId);
    expect(api.members.get(`${STAFF}:${adminId}`)).toEqual([FOUNDER_ORG_ROLE]);
    expect(api.iamMembers.get(adminId)).toEqual([FIRST_ADMIN_IAM_ROLE]);
    expect(await api.findAuthorization(adminId)).toEqual(
      expect.objectContaining({ roleKeys: [FIRST_ADMIN_ROLE] }),
    );
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    expect(api.pats.get(provisionerId)).toHaveLength(1);

    expect(store.tenancies[0]?.idpOrgs).toEqual([
      { zitadelOrgId: STAFF, kind: 'staff', name: 'Techrida Staff', party: null },
    ]);
    // No personas: the kernel seed never creates dev people or parties.
    expect(store.kernelPersonas).toEqual([undefined]);

    const zitadelEnv = parseEnv(await files.read('zitadel.env'));
    expect(zitadelEnv['OIDC_ALLOWED_AZP']).toBe('client-1,client-2');
    expect(zitadelEnv['OIDC_ISSUER']).toBe('https://auth.bos.techrida.com');
    expect(zitadelEnv['ZITADEL_STAFF_ORG_ID']).toBe(STAFF);
    expect(Object.keys(zitadelEnv).some((k) => /TOKEN|KEY|SECRET/.test(k))).toBe(false);

    const mutationsAfterFirst = api.mutations;
    const second = await runProdBootstrap(deps);
    expect(second.changes).toEqual([]);
    expect(second.warnings).toEqual([]);
    expect(api.mutations).toBe(mutationsAfterFirst);
    expect(api.pats.get(provisionerId)).toHaveLength(1);
  });

  it('records the first-instance admin on the staff org, so the app hides that row (PROD-U29)', async () => {
    const { api, store, deps } = setup();

    await runProdBootstrap(deps);

    expect(store.tenancies[0]?.staffFirstInstanceAdminId).toBe(api.userIdOf(ADMIN_USERNAME));
  });

  it('pins forceMfa on the staff org policy, which keeps TOTP and private password reset', async () => {
    const { api, deps } = setup();
    const pinned: [string, OrgLoginPolicyPatch][] = [];
    const ensureOrgLoginPolicy = api.ensureOrgLoginPolicy.bind(api);
    api.ensureOrgLoginPolicy = (orgId, patch) => {
      pinned.push([orgId, { ...patch }]);
      return ensureOrgLoginPolicy(orgId, patch);
    };
    await runProdBootstrap(deps);
    expect(pinned).toEqual([
      [STAFF, { ...STAFF_LOGIN_POLICY, defaultRedirectUri: 'https://app.bos.techrida.com/' }],
    ]);
    expect(STAFF_LOGIN_POLICY).toEqual(
      expect.objectContaining({ allowRegister: false, forceMfa: true, mfaInitSkipLifetime: '0s' }),
    );
    // A custom org policy keeps its own factor list, so it must have been copied after TOTP was allowed.
    expect(api.orgPolicies.get(STAFF)).toEqual({
      forceMfa: true,
      allowRegister: false,
      mfaInitSkipLifetime: '0s',
      privateReset: true,
      secondFactors: ['SECOND_FACTOR_TYPE_OTP'],
      defaultRedirectUri: 'https://app.bos.techrida.com/',
    });
  });

  it('sends sign-ins without an app request to the workspace: instance and staff policy defaultRedirectUri', async () => {
    const { api, deps } = setup();
    const first = await runProdBootstrap(deps);
    expect(api.loginPolicy['defaultRedirectUri']).toBe('https://app.bos.techrida.com/');
    expect(api.orgPolicies.get(STAFF)?.defaultRedirectUri).toBe('https://app.bos.techrida.com/');
    expect(first.changes).toContain(
      'login policy: sign-in without an app request continues to https://app.bos.techrida.com/',
    );

    // Equal: a second run leaves both alone.
    const mutations = api.mutations;
    expect((await runProdBootstrap(deps)).changes).toEqual([]);
    expect(api.mutations).toBe(mutations);

    // Missing or different (an instance from before this setting): the post-upgrade rerun sets it.
    api.loginPolicy = { ...api.loginPolicy, defaultRedirectUri: 'https://old.example.com/' };
    const { defaultRedirectUri: _set, ...staff } = api.orgPolicies.get(STAFF)!;
    api.orgPolicies.set(STAFF, staff);
    const rerun = await runProdBootstrap(deps);
    expect(api.loginPolicy['defaultRedirectUri']).toBe('https://app.bos.techrida.com/');
    expect(api.orgPolicies.get(STAFF)?.defaultRedirectUri).toBe('https://app.bos.techrida.com/');
    expect(rerun.changes).toEqual(
      expect.arrayContaining([
        'login policy: sign-in without an app request continues to https://app.bos.techrida.com/',
        'staff login policy: forceMfa on, MFA setup not skippable, no self-registration',
      ]),
    );
  });

  it('turns forceMfa on for a staff org policy that was made custom before it', async () => {
    const { api, deps } = setup();
    api.orgPolicies.set(STAFF, {
      forceMfa: false,
      allowRegister: false,
      mfaInitSkipLifetime: undefined,
      privateReset: true,
      secondFactors: ['SECOND_FACTOR_TYPE_OTP'],
    });
    const result = await runProdBootstrap(deps);
    expect(api.orgPolicies.get(STAFF)?.forceMfa).toBe(true);
    expect(api.orgPolicies.get(STAFF)?.mfaInitSkipLifetime).toBe('0s');
    expect(result.changes).toContain(
      'staff login policy: forceMfa on, MFA setup not skippable, no self-registration',
    );
  });

  it.each([
    ['a machine user', { kind: 'machine' as const }, /machine user/],
    [
      'deactivated',
      { kind: 'human' as const, state: 'USER_STATE_INACTIVE' },
      /USER_STATE_INACTIVE/,
    ],
    ['locked', { state: 'USER_STATE_LOCKED' }, /not active/],
    [
      'someone else by email',
      { kind: 'human' as const, email: 'other@techrida.com' },
      /different or no email/,
    ],
  ])(
    'refuses an existing first admin that is %s, before any write',
    async (_label, extra, message) => {
      const { api, files, deps } = setup();
      const adminId = api.preexisting(STAFF, ADMIN_EMAIL, extra);
      await expect(runProdBootstrap(deps)).rejects.toThrow(message);
      expect(api.mutations).toBe(0);
      expect(api.members.has(`${STAFF}:${adminId}`)).toBe(false);
      expect(api.iamMembers.has(adminId)).toBe(false);
      expect(await files.read(API_ENV_FILE)).toBeUndefined();
    },
  );

  it.each([
    ['kind', /unknown kind/],
    ['state', /unknown state/],
    ['email', /different or no email/],
  ] as const)(
    'refuses an existing first admin whose %s ZITADEL did not report, before any write',
    async (field, message) => {
      const { api, deps } = setup();
      const adminId = api.preexisting(STAFF, ADMIN_EMAIL, {}, [field]);
      await expect(
        runProdBootstrap({ ...deps, firstAdmin: { ...deps.firstAdmin!, password: '' } }),
      ).rejects.toThrow(message);
      expect(api.mutations).toBe(0);
      expect(api.iamMembers.has(adminId)).toBe(false);
    },
  );

  it.each([
    ['a human user', { kind: 'human' as const }, []],
    ['of no reported kind', {}, ['kind'] as const],
  ])(
    'refuses an existing provisioner that is %s, and grants, issues or writes nothing',
    async (_label, extra, missing) => {
      const { api, files, deps } = setup();
      const id = api.preexisting(STAFF, PROVISIONER_USER, extra, missing);
      await files.write(API_ENV_FILE, 'ZITADEL_PROVISIONER_TOKEN=old-token\n');
      await expect(runProdBootstrap(deps)).rejects.toThrow(/not a machine user/);
      expect(api.mutations).toBe(0);
      expect(api.members.has(`${STAFF}:${id}`)).toBe(false);
      expect(api.pats.has(id)).toBe(false);
      expect(await files.read(API_ENV_FILE)).toBe('ZITADEL_PROVISIONER_TOKEN=old-token\n');
    },
  );

  it.each([
    ['reported unverified', { emailVerified: false }, []],
    ['of no reported verification', {}, ['emailVerified'] as const],
  ])(
    'refuses an existing first admin whose email is %s, before any write',
    async (_label, extra, missing) => {
      const { api, files, deps } = setup();
      const adminId = api.preexisting(STAFF, ADMIN_EMAIL, extra, missing);
      await expect(
        runProdBootstrap({ ...deps, firstAdmin: { ...deps.firstAdmin!, password: '' } }),
      ).rejects.toThrow(/email is not verified/);
      expect(api.mutations).toBe(0);
      expect(api.iamMembers.has(adminId)).toBe(false);
      expect(await files.read(API_ENV_FILE)).toBeUndefined();
    },
  );

  it('accepts its own unverified first admin on re-runs by the recorded id, and only by it', async () => {
    const { api, files, deps } = setup();
    // Like a ZITADEL that does not report the created admin's email as verified.
    await runProdBootstrap(deps);
    const adminId = api.userIdOf(ADMIN_EMAIL);
    expect(parseEnv(await files.read(STATE_FILE))['FIRST_ADMIN_USER_ID']).toBe(adminId);
    const second = await runProdBootstrap(deps);
    expect(second.firstAdminUserId).toBe(adminId);
    expect(second.changes).toEqual([]);

    const state = parseEnv(await files.read(STATE_FILE));
    delete state['FIRST_ADMIN_USER_ID'];
    await files.write(STATE_FILE, renderEnv(state));
    await expect(runProdBootstrap(deps)).rejects.toThrow(/email is not verified/);
  });

  it('accepts an existing first admin whose profile email differs only in case', async () => {
    const { api, deps } = setup();
    const adminId = api.preexisting(STAFF, ADMIN_EMAIL, {
      kind: 'human',
      state: 'USER_STATE_ACTIVE',
      email: ADMIN_EMAIL.toUpperCase(),
    });
    const result = await runProdBootstrap({
      ...deps,
      firstAdmin: { ...deps.firstAdmin!, password: '' },
    });
    expect(result.firstAdminUserId).toBe(adminId);
    expect(api.iamMembers.get(adminId)).toEqual([FIRST_ADMIN_IAM_ROLE]);
  });

  it('warns, without re-adding, when the first admin is an instance member without IAM_OWNER', async () => {
    const { api, deps } = setup();
    const adminId = api.preexisting(STAFF, ADMIN_EMAIL, { kind: 'human' });
    api.iamMembers.set(adminId, ['IAM_USER_MANAGER']);
    const result = await runProdBootstrap({
      ...deps,
      firstAdmin: { ...deps.firstAdmin!, password: '' },
    });
    expect(api.iamMembers.get(adminId)).toEqual(['IAM_USER_MANAGER']);
    expect(result.warnings.join('\n')).toMatch(/instance member without IAM_OWNER/);
  });

  it.each([
    ['IAM_OWNER on the instance', 'iam', 'IAM_OWNER'],
    ['ORG_OWNER on the staff org', 'org', 'ORG_OWNER'],
  ])(
    'refuses a provisioner that holds %s, and issues or writes no PAT',
    async (label, where, role) => {
      const { api, files, deps } = setup();
      const id = api.preexisting(STAFF, PROVISIONER_USER, { kind: 'machine' });
      api.members.set(
        `${STAFF}:${id}`,
        where === 'org' ? [...PROVISIONER_ROLES, role] : [...PROVISIONER_ROLES],
      );
      api.iamMembers.set(
        id,
        where === 'iam' ? [...PROVISIONER_IAM_ROLES, role] : [...PROVISIONER_IAM_ROLES],
      );
      // A token from an earlier run must not be reused either.
      await files.write(API_ENV_FILE, 'ZITADEL_PROVISIONER_TOKEN=old-token\n');
      api.pats.set(id, [{ id: 'old-pat' }]);
      await expect(runProdBootstrap(deps)).rejects.toThrow(label);
      expect(api.mutations).toBe(0);
      expect(api.pats.get(id)).toEqual([{ id: 'old-pat' }]);
      expect(await files.read(API_ENV_FILE)).toBe('ZITADEL_PROVISIONER_TOKEN=old-token\n');
    },
  );

  it('does not change the password of a first admin that already exists', async () => {
    const { api, deps } = setup();
    const adminId = api.preexisting(STAFF, ADMIN_EMAIL);
    const result = await runProdBootstrap({
      ...deps,
      firstAdmin: { ...deps.firstAdmin!, password: '' },
    });
    expect(result.firstAdminUserId).toBe(adminId);
    expect(api.passwords.has(adminId)).toBe(false);
    expect(result.changes).not.toContain(`created first admin ${ADMIN_EMAIL}`);
  });

  it('reuses the provisioner PAT from zitadel-api.env while ZITADEL still lists one', async () => {
    const { api, files, deps } = setup();
    await runProdBootstrap(deps);
    const token = parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN'];
    await runProdBootstrap(deps);
    expect(parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN']).toBe(token);
    // ZITADEL lost the PAT (fresh instance volume): a new one is minted.
    api.pats.set(api.userIdOf(PROVISIONER_USER), []);
    const third = await runProdBootstrap(deps);
    expect(third.changes).toContain(`issued a PAT for ${PROVISIONER_USER} (expires 2027-11-30)`);
  });

  it('reuses a saved provisioner PAT that ZITADEL lists on its second page', async () => {
    const { api, files, deps } = setup();
    await runProdBootstrap(deps);
    const token = parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN'];
    const id = api.userIdOf(PROVISIONER_USER);
    const older = Array.from({ length: 100 }, (_, i) => ({ id: `older-pat-${i}` }));
    api.pats.set(id, [...older, ...(api.pats.get(id) ?? [])]);
    // A page holds 100 PATs: the saved one is the 101st.
    api.listPats = (userId) => Promise.resolve((api.pats.get(userId) ?? []).slice(0, 100));
    api.listAllPats = (userId) => Promise.resolve(api.pats.get(userId) ?? []);
    const run = await runProdBootstrap(deps);
    expect(run.provisionerTokenMinted).toBe(false);
    expect(run.changes.join('\n')).not.toMatch(/issued a PAT/);
    expect(parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN']).toBe(token);
  });

  it.each([
    [
      'a restored token whose id ZITADEL no longer lists',
      () => 'ZITADEL_PROVISIONER_TOKEN=revoked-old-token\nZITADEL_PROVISIONER_TOKEN_ID=pat-old\n',
    ],
    ['a token saved without its id', () => 'ZITADEL_PROVISIONER_TOKEN=revoked-old-token\n'],
  ])('mints a fresh provisioner PAT instead of reusing %s', async (_label, content) => {
    const { files, deps } = setup();
    await runProdBootstrap(deps);
    await files.write(API_ENV_FILE, content());
    const run = await runProdBootstrap(deps);
    expect(run.changes).toContain(`issued a PAT for ${PROVISIONER_USER} (expires 2027-11-30)`);
    const saved = parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN'];
    expect(saved).toMatch(/^pat-token-secret-/);
  });

  it('mints a fresh provisioner PAT when the saved id is listed but the saved value does not authenticate', async () => {
    const { files, deps } = setup();
    await runProdBootstrap(deps);
    const saved = parseEnv(await files.read(API_ENV_FILE));
    await files.write(
      API_ENV_FILE,
      renderEnv({ ...saved, ZITADEL_PROVISIONER_TOKEN: 'hand-repaired-wrong-value' }),
    );
    const run = await runProdBootstrap(deps);
    expect(run.provisionerTokenMinted).toBe(true);
    expect(run.changes).toContain(`issued a PAT for ${PROVISIONER_USER} (expires 2027-11-30)`);
    const after = parseEnv(await files.read(API_ENV_FILE));
    expect(after['ZITADEL_PROVISIONER_TOKEN']).toMatch(/^pat-token-secret-/);
    expect(after['ZITADEL_PROVISIONER_TOKEN_ID']).not.toBe(saved['ZITADEL_PROVISIONER_TOKEN_ID']);
  });

  it.each([
    ['no record of a mint', () => ({})],
    [
      'a record of another mint',
      () => ({ PROVISIONER_TOKEN_ID: 'pat-other', PROVISIONER_TOKEN_SHA256: sha256('other') }),
    ],
  ])(
    'mints and records a fresh provisioner PAT instead of reusing a live saved one with %s while the provisioner has other PATs',
    async (_label, record) => {
      const { api, files, deps } = setup();
      await runProdBootstrap(deps);
      const forget = async (patch: Record<string, string>) => {
        const {
          PROVISIONER_TOKEN_ID: _id,
          PROVISIONER_TOKEN_SHA256: _sha,
          ...rest
        } = parseEnv(await files.read(STATE_FILE));
        await files.write(STATE_FILE, renderEnv({ ...rest, ...patch }));
      };
      await forget(record());
      const provisionerId = api.userIdOf(PROVISIONER_USER);
      api.pats.set(provisionerId, [
        { id: 'pat-held-by-api' },
        ...(api.pats.get(provisionerId) ?? []),
      ]);
      const before = parseEnv(await files.read(API_ENV_FILE));
      const run = await runProdBootstrap(deps);
      expect(run.provisionerTokenMinted).toBe(true);
      const after = parseEnv(await files.read(API_ENV_FILE));
      expect(after['ZITADEL_PROVISIONER_TOKEN_ID']).not.toBe(
        before['ZITADEL_PROVISIONER_TOKEN_ID'],
      );
      expect(parseEnv(await files.read(STATE_FILE))).toMatchObject({
        PROVISIONER_TOKEN_ID: after['ZITADEL_PROVISIONER_TOKEN_ID'],
        PROVISIONER_TOKEN_SHA256: sha256(after['ZITADEL_PROVISIONER_TOKEN'] ?? ''),
      });

      // Alone, an unrecorded saved PAT is reused: nothing else could be revoked in its place.
      await forget({});
      api.pats.set(
        provisionerId,
        (api.pats.get(provisionerId) ?? []).filter(
          (p) => p.id === after['ZITADEL_PROVISIONER_TOKEN_ID'],
        ),
      );
      expect((await runProdBootstrap(deps)).provisionerTokenMinted).toBe(false);
    },
  );

  it('mints a fresh provisioner PAT when the saved one has expired', async () => {
    const { api, files, deps } = setup();
    await runProdBootstrap(deps);
    const token = parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN'];
    const id = api.userIdOf(PROVISIONER_USER);
    api.pats.set(
      id,
      (api.pats.get(id) ?? []).map((p) => ({ ...p, expirationDate: '2026-11-01T00:00:00Z' })),
    );
    await runProdBootstrap(deps);
    expect(parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN']).not.toBe(token);
  });

  it.each([
    ['no expiry on either side', undefined],
    ['an unparsable expiry', 'not-a-date'],
    ['less than 30 days left', '2026-12-10T10:00:00Z'],
  ])('mints a fresh provisioner PAT when the saved one has %s', async (_label, expiry) => {
    const { api, files, deps } = setup();
    await runProdBootstrap(deps);
    const saved = parseEnv(await files.read(API_ENV_FILE));
    delete saved['ZITADEL_PROVISIONER_TOKEN_EXPIRES'];
    await files.write(API_ENV_FILE, renderEnv(saved));
    const id = api.userIdOf(PROVISIONER_USER);
    api.pats.set(
      id,
      (api.pats.get(id) ?? []).map(({ id: patId }) =>
        expiry === undefined ? { id: patId } : { id: patId, expirationDate: expiry },
      ),
    );
    const run = await runProdBootstrap(deps);
    expect(run.changes).toContain(`issued a PAT for ${PROVISIONER_USER} (expires 2027-11-30)`);
    expect(parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN']).not.toBe(
      saved['ZITADEL_PROVISIONER_TOKEN'],
    );
  });

  it('saves a minted provisioner PAT with its id before a later step can fail', async () => {
    const { api, files, deps } = setup();
    api.createTarget = () => Promise.reject(new Error('not reached'));
    const addIamMember = api.addIamMember.bind(api);
    api.addIamMember = (userId, roles) =>
      roles.includes(FIRST_ADMIN_IAM_ROLE)
        ? Promise.reject(new ZitadelError('/admin/v1/members', 503, 'unavailable'))
        : addIamMember(userId, roles);
    await expect(runProdBootstrap(deps)).rejects.toThrow(/503/);
    const [pat] = api.pats.get(api.userIdOf(PROVISIONER_USER)) ?? [];
    const saved = parseEnv(await files.read(API_ENV_FILE));
    expect(saved['ZITADEL_PROVISIONER_TOKEN']).toBe(`pat-token-secret-${pat?.id}`);
    expect(saved['ZITADEL_PROVISIONER_TOKEN_ID']).toBe(pat?.id);
  });

  it('creates the workspace and portal apps outside development mode', async () => {
    const { api, deps } = setup();
    await runProdBootstrap(deps);
    expect(api.apps.get(APP_NAME)?.developmentMode).toBeUndefined();
    expect(api.apps.get(PORTAL_APP_NAME)?.developmentMode).toBeUndefined();
  });

  it('pins an existing app to the approved production URIs and turns development mode off', async () => {
    const { api, deps } = setup();
    await runProdBootstrap(deps);
    const app = api.apps.get(PORTAL_APP_NAME)!;
    app.redirectUris = [
      'https://portal.bos.techrida.com/auth/callback',
      'https://evil.example.com/auth/callback',
    ];
    app.postLogoutRedirectUris = ['https://evil.example.com/'];
    app.developmentMode = true;
    const run = await runProdBootstrap(deps);
    expect(api.apps.get(PORTAL_APP_NAME)?.redirectUris).toEqual([
      'https://portal.bos.techrida.com/auth/callback',
    ]);
    expect(api.apps.get(PORTAL_APP_NAME)?.postLogoutRedirectUris).toEqual([
      'https://portal.bos.techrida.com/',
    ]);
    expect(api.apps.get(PORTAL_APP_NAME)?.developmentMode).toBeUndefined();
    expect(run.changes.join('\n')).toMatch(/OIDC app "Business OS portal"/);
  });

  it('replaces a redirect URI that is not the approved one', async () => {
    const { api, deps } = setup();
    await runProdBootstrap(deps);
    const app = api.apps.get(APP_NAME)!;
    app.redirectUris = ['https://other.example.com/auth/callback'];
    await runProdBootstrap(deps);
    expect(api.apps.get(APP_NAME)?.redirectUris).toEqual([
      'https://app.bos.techrida.com/auth/callback',
      'https://bos.techrida.com/mcp/callback',
    ]);
  });

  it('converts the public apps of an install bootstrapped before PROD-U42, keeping their client ids', async () => {
    const { api, files, deps } = setup();
    await runProdBootstrap(deps);
    for (const app of api.apps.values()) app.authMethodType = 'OIDC_AUTH_METHOD_TYPE_NONE';
    await files.write(WORKSPACE_ENV_FILE, '');
    await files.write(PORTAL_ENV_FILE, 'OIDC_CLIENT_ID=client-2\n');

    const run = await runProdBootstrap(deps);

    const workspace = api.apps.get(APP_NAME)!;
    const portal = api.apps.get(PORTAL_APP_NAME)!;
    expect(workspace.authMethodType).toBe('OIDC_AUTH_METHOD_TYPE_BASIC');
    expect(portal.authMethodType).toBe('OIDC_AUTH_METHOD_TYPE_BASIC');
    expect(parseEnv(await files.read(WORKSPACE_ENV_FILE))).toEqual({
      OIDC_CLIENT_SECRET: api.appSecrets.get(workspace.id),
    });
    expect(parseEnv(await files.read(PORTAL_ENV_FILE))).toEqual({
      OIDC_CLIENT_ID: 'client-2',
      OIDC_CLIENT_SECRET: api.appSecrets.get(portal.id),
    });
    expect(parseEnv(await files.read('zitadel.env'))['OIDC_CLIENT_ID']).toBe('client-1');
    expect(run.changes.join('\n')).toMatch(/OIDC app "workspace" a confidential client/);
    expect(run.changes.join('\n')).toMatch(/OIDC app "Business OS portal" a confidential client/);
  });

  it('gives both apps back the refresh token grant an earlier update dropped, once', async () => {
    const { api, deps } = setup();
    await runProdBootstrap(deps);
    // What ZITADEL v4.20.8 leaves after an UpdateApplication without grant types: the code grant alone.
    for (const app of api.apps.values()) app.grantTypes = ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE'];

    const run = await runProdBootstrap(deps);

    for (const name of [APP_NAME, PORTAL_APP_NAME]) {
      expect(api.apps.get(name)?.grantTypes).toEqual([
        'OIDC_GRANT_TYPE_AUTHORIZATION_CODE',
        'OIDC_GRANT_TYPE_REFRESH_TOKEN',
      ]);
    }
    expect(run.changes.join('\n')).toMatch(/grant types of OIDC app "workspace"/);
    expect(run.changes.join('\n')).toMatch(/grant types of OIDC app "Business OS portal"/);
    api.grantRepairs.length = 0;
    await runProdBootstrap(deps);
    expect(api.grantRepairs).toEqual([]);
  });

  it('keeps the saved client secrets on a rerun', async () => {
    const { api, files, deps } = setup();
    await runProdBootstrap(deps);
    const before = [await files.read(WORKSPACE_ENV_FILE), await files.read(PORTAL_ENV_FILE)];
    await runProdBootstrap(deps);
    expect(api.secretsGenerated).toBe(0);
    expect([await files.read(WORKSPACE_ENV_FILE), await files.read(PORTAL_ENV_FILE)]).toEqual(
      before,
    );
  });

  it('keeps the webhook signing key on disk when a later step fails', async () => {
    const { api, files, deps } = setup();
    const addIamMember = api.addIamMember.bind(api);
    api.addIamMember = (userId, roles) =>
      roles.includes(FIRST_ADMIN_IAM_ROLE)
        ? Promise.reject(new ZitadelError('/admin/v1/members', 503, 'unavailable'))
        : addIamMember(userId, roles);
    await expect(runProdBootstrap(deps)).rejects.toThrow(/503/);
    expect(api.targets).toHaveLength(1);
    expect(parseEnv(await files.read(API_ENV_FILE))['ZITADEL_ACTIONS_SIGNING_KEY']).toBe(
      `signing-secret-${api.targets[0]!.id}`,
    );
  });

  it('keeps keys of zitadel-api.env it does not manage', async () => {
    const { files, deps } = setup();
    await files.write(API_ENV_FILE, 'OPERATOR_NOTE=keep\n');
    await runProdBootstrap(deps);
    expect(parseEnv(await files.read(API_ENV_FILE))['OPERATOR_NOTE']).toBe('keep');
  });

  it('warns when no first admin is given', async () => {
    const { deps } = setup();
    const { firstAdmin: _drop, ...rest } = deps;
    const result = await runProdBootstrap(rest);
    expect(result.warnings.join('\n')).toMatch(/no first admin given/);
  });

  it('never logs a password, PAT, signing key or token', async () => {
    const { logs, files, deps } = setup();
    await runProdBootstrap(deps);
    const apiEnv = parseEnv(await files.read(API_ENV_FILE));
    const secrets = [
      ADMIN_PASSWORD,
      ...Object.values(apiEnv),
      parseEnv(await files.read(WORKSPACE_ENV_FILE))['OIDC_CLIENT_SECRET'] ?? 'missing',
      parseEnv(await files.read(PORTAL_ENV_FILE))['OIDC_CLIENT_SECRET'] ?? 'missing',
    ];
    expect(secrets.length).toBeGreaterThanOrEqual(5);
    const output = logs.join('\n');
    for (const secret of secrets) expect(output).not.toContain(secret);
  });
});

describe('runtime files on disk', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('writes exactly the four env files, mode 0600, with no dev or load-test clients', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bos-bootstrap-prod-'));
    const { deps } = setup(new DevDir(dir));
    await runProdBootstrap(deps);
    expect((await readdir(dir)).sort()).toEqual(
      [API_ENV_FILE, 'zitadel.env', PORTAL_ENV_FILE, WORKSPACE_ENV_FILE, STATE_FILE].sort(),
    );
    for (const name of await readdir(dir)) {
      expect((await stat(join(dir, name))).mode & 0o777).toBe(0o600);
    }
    const files = new DevDir(dir);
    const azp = parseEnv(await files.read('zitadel.env'))['OIDC_ALLOWED_AZP'] ?? '';
    expect(azp.split(',')).toHaveLength(2);
    expect(azp).not.toMatch(/loadtest|perf/);
    expect(parseEnv(await files.read(PORTAL_ENV_FILE))).toEqual({
      OIDC_CLIENT_ID: 'client-2',
      OIDC_CLIENT_SECRET: 'app-secret-2',
    });
    expect(parseEnv(await files.read(WORKSPACE_ENV_FILE))).toEqual({
      OIDC_CLIENT_SECRET: 'app-secret-1',
    });
    // zitadel.env reaches api, worker and portal too: no client secret there.
    expect(await files.read('zitadel.env')).not.toMatch(/SECRET/);
    expect(Object.keys(parseEnv(await files.read(API_ENV_FILE))).sort()).toEqual([
      'ZITADEL_ACTIONS_SIGNING_KEY',
      'ZITADEL_PROVISIONER_TOKEN',
      'ZITADEL_PROVISIONER_TOKEN_EXPIRES',
      'ZITADEL_PROVISIONER_TOKEN_ID',
    ]);
  });
});

describe('finalizeProdBootstrap', () => {
  const finalizeDeps = async () => {
    const ctx = setup();
    // Like production: finalize follows a run that minted nothing, and api and worker were recreated after the first
    // run's mint (compose.prod.yaml step 5), which the operator states with --api-recreated.
    await runProdBootstrap(ctx.deps);
    const bootstrap = await runProdBootstrap(ctx.deps);
    const removed: string[] = [];
    return {
      ...ctx,
      bootstrapDeps: ctx.deps,
      bootstrap,
      removed,
      deps: {
        api: ctx.api,
        files: ctx.files,
        whoAmIWithToken: (token: string) => ctx.api.whoAmIWithToken(token),
        bootstrap,
        adminUsername: ADMIN_USERNAME,
        apiRecreated: true,
        patFile: '/zitadel/admin/admin.pat',
        retireWaitMs: 0,
        removeFile: (path: string) => {
          removed.push(path);
          return Promise.resolve();
        },
        log: (line: string) => ctx.logs.push(line),
      },
    };
  };

  it('retires the first-instance admin, deactivates the service account, revokes its PATs and deletes admin.pat', async () => {
    const { api, removed, deps } = await finalizeDeps();
    const done = await finalizeProdBootstrap(deps);
    expect(api.deactivated.has(api.userIdOf(ADMIN_USERNAME))).toBe(true);
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(true);
    expect(api.deactivated.has(api.userIdOf(ADMIN_EMAIL))).toBe(false);
    expect(api.removedPats).toEqual(['sa-pat-1']);
    expect(removed).toEqual(['/zitadel/admin/admin.pat']);
    expect(done).toEqual([
      `retired first-instance admin ${ADMIN_USERNAME} (deactivated)`,
      `deactivated ${BOOTSTRAP_SA_USER}`,
      `revoked a PAT of ${BOOTSTRAP_SA_USER} (id sa-pat-1)`,
      'deleted /zitadel/admin/admin.pat',
    ]);
  });

  it('records that it finalized in the state file before it deletes admin.pat', async () => {
    const { files, deps } = await finalizeDeps();
    const markerAtRemoval: (string | undefined)[] = [];
    await finalizeProdBootstrap({
      ...deps,
      removeFile: async () => {
        markerAtRemoval.push(parseEnv(await files.read(STATE_FILE))['FINALIZED_AT']);
      },
    });
    expect(markerAtRemoval).toEqual([expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d/)]);
  });

  it('still deletes admin.pat when revocation answers 401 after the deactivation', async () => {
    const { api, removed, logs, deps } = await finalizeDeps();
    api.removePatStatus = 401;
    await finalizeProdBootstrap(deps);
    expect(api.removedPats).toEqual([]);
    expect(removed).toEqual(['/zitadel/admin/admin.pat']);
    expect(logs.join('\n')).toMatch(/not revoked \(answered 401/);
  });

  it('refuses while the bootstrap has warnings, and touches nothing', async () => {
    const { api, removed, deps } = await finalizeDeps();
    const before = api.mutations;
    await expect(
      finalizeProdBootstrap({
        ...deps,
        bootstrap: { ...deps.bootstrap, warnings: ['manual step'] },
      }),
    ).rejects.toThrow(/refused/);
    expect(api.mutations).toBe(before);
    expect(removed).toEqual([]);
  });

  it('refuses when the first admin is not ORG_OWNER', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.members.set(`${STAFF}:${api.userIdOf(ADMIN_EMAIL)}`, ['ORG_USER_MANAGER']);
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(/not ORG_OWNER/);
    expect(removed).toEqual([]);
  });

  it('refuses when the first admin is not IAM_OWNER on the instance', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.iamMembers.set(api.userIdOf(ADMIN_EMAIL), ['IAM_USER_MANAGER']);
    const before = api.mutations;
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(/not IAM_OWNER on the instance/);
    expect(api.mutations).toBe(before);
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);
  });

  it('refuses when the first admin was deactivated since the bootstrap', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.deactivated.add(api.userIdOf(ADMIN_EMAIL));
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(/USER_STATE_INACTIVE, not active/);
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(false);
    expect(removed).toEqual([]);
  });

  it.each([
    ['a machine user', { kind: 'machine' as const }, /not a human user/],
    ['of no reported kind', { kind: undefined }, /not a human user/],
    ['in no reported state', { state: undefined }, /unknown state, not active/],
  ])(
    'refuses when the first admin is now %s, and retires nothing',
    async (_label, override, message) => {
      const { api, removed, deps } = await finalizeDeps();
      const findUser = api.findUser.bind(api);
      api.findUser = async (orgId, username) => {
        const user = await findUser(orgId, username);
        if (!user || username !== ADMIN_EMAIL) return user;
        const changed: UserInfo = { ...user };
        for (const [key, value] of Object.entries(override)) {
          if (value === undefined) delete changed[key as 'kind' | 'state'];
          else Object.assign(changed, { [key]: value });
        }
        return changed;
      };
      const before = api.mutations;
      await expect(finalizeProdBootstrap(deps)).rejects.toThrow(message);
      expect(api.mutations).toBe(before);
      expect(api.deactivated.size).toBe(0);
      expect(removed).toEqual([]);
    },
  );

  it('refuses without the first admin email (BOS_FIRST_ADMIN_EMAIL unset at finalize)', async () => {
    const { removed, deps } = await finalizeDeps();
    await expect(
      finalizeProdBootstrap({
        ...deps,
        bootstrap: { ...deps.bootstrap, firstAdminUserId: undefined, firstAdminEmail: undefined },
      }),
    ).rejects.toThrow(/BOS_FIRST_ADMIN_EMAIL/);
    expect(removed).toEqual([]);
  });

  it('keeps admin.pat when the service account is not found', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.deactivated.clear();
    const findUser = api.findUser.bind(api);
    api.findUser = (orgId, username) =>
      username === BOOTSTRAP_SA_USER ? Promise.resolve(undefined) : findUser(orgId, username);
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(/token file is kept/);
    expect(removed).toEqual([]);
  });

  it('bootstrap records the first-instance admin id in the runtime state file', async () => {
    const { api, files, bootstrap } = await finalizeDeps();
    const adminId = api.userIdOf(ADMIN_USERNAME);
    expect(parseEnv(await files.read(STATE_FILE))['FIRST_INSTANCE_ADMIN_USER_ID']).toBe(adminId);
    expect(bootstrap.firstInstanceAdminUserId).toBe(adminId);
  });

  it('retires the first-instance admin by its recorded id after a rename', async () => {
    const { api, deps } = await finalizeDeps();
    const adminId = api.userIdOf(ADMIN_USERNAME);
    api.rename(adminId, 'renamed-admin@bos.techrida.com');
    await finalizeProdBootstrap(deps);
    expect(api.deactivated.has(adminId)).toBe(true);
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(true);
  });

  it('refuses when no first-instance admin id was recorded, and keeps the service account and admin.pat', async () => {
    const { api, removed, deps } = await finalizeDeps();
    await expect(
      finalizeProdBootstrap({
        ...deps,
        bootstrap: { ...deps.bootstrap, firstInstanceAdminUserId: undefined },
      }),
    ).rejects.toThrow(/--admin-already-retired/);
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);
  });

  it('refuses when the recorded first-instance admin is gone, unless --admin-already-retired', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.remove(api.userIdOf(ADMIN_USERNAME));
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(/--admin-already-retired/);
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);

    await finalizeProdBootstrap({ ...deps, adminAlreadyRetired: true });
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(true);
    expect(removed).toEqual(['/zitadel/admin/admin.pat']);
  });

  it('refuses before touching the service account when the admin still reads as active', async () => {
    const { api, removed, deps } = await finalizeDeps();
    const adminId = api.userIdOf(ADMIN_USERNAME);
    api.stuckActive.add(adminId);
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(/still USER_STATE_ACTIVE/);
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(false);
    expect(api.removedPats).toEqual([]);
    expect(removed).toEqual([]);
  });

  it('retires the recorded first-instance admin even when ZITADEL_ADMIN_USERNAME now names the service account', async () => {
    const { api, removed, deps } = await finalizeDeps();
    await finalizeProdBootstrap({ ...deps, adminUsername: BOOTSTRAP_SA_USER });
    expect(api.deactivated.has(api.userIdOf(ADMIN_USERNAME))).toBe(true);
    expect(removed).toEqual(['/zitadel/admin/admin.pat']);
  });

  it('refuses without a recorded first-instance admin even when ZITADEL_ADMIN_USERNAME names the service account', async () => {
    const { api, removed, deps } = await finalizeDeps();
    await expect(
      finalizeProdBootstrap({
        ...deps,
        adminUsername: BOOTSTRAP_SA_USER,
        bootstrap: { ...deps.bootstrap, firstInstanceAdminUserId: undefined },
      }),
    ).rejects.toThrow(/--admin-already-retired/);
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);
  });

  it('refuses when the service account name now belongs to another account than the one admin.pat is', async () => {
    const { api, removed, deps } = await finalizeDeps();
    const realSa = api.userIdOf(BOOTSTRAP_SA_USER);
    api.rename(realSa, 'bos-bootstrap-sa-renamed');
    const impostor = api.preexisting(STAFF, BOOTSTRAP_SA_USER, { kind: 'machine' });
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(/admin\.pat authenticates as/);
    expect(api.deactivated.has(impostor)).toBe(false);
    expect(api.deactivated.has(realSa)).toBe(false);
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);
  });

  it.each([
    ['a human user', { kind: 'human' as const }, STAFF],
    ['a machine user of another org', {}, 'other-org'],
  ])('refuses when admin.pat authenticates as %s', async (_label, extra, orgId) => {
    const { api, removed, deps } = await finalizeDeps();
    const whoAmI = api.whoAmI.bind(api);
    api.whoAmI = async () => ({ ...(await whoAmI()), ...extra, orgId });
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(/admin\.pat authenticates as/);
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);
  });

  it('with --admin-already-retired, refuses while another active human still holds IAM_OWNER', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.remove(api.userIdOf(ADMIN_USERNAME));
    const rogue = api.preexisting(STAFF, 'someone@techrida.com');
    api.iamMembers.set(rogue, ['IAM_OWNER']);
    await expect(finalizeProdBootstrap({ ...deps, adminAlreadyRetired: true })).rejects.toThrow(
      /still hold IAM_OWNER/,
    );
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);
  });

  it('with --admin-already-retired, ignores machine and deactivated IAM_OWNERs and the recorded first admin', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.remove(api.userIdOf(ADMIN_USERNAME));
    const retired = api.preexisting(STAFF, 'retired@techrida.com');
    api.iamMembers.set(retired, ['IAM_OWNER']);
    api.deactivated.add(retired);
    api.iamMembers.set(api.userIdOf(BOOTSTRAP_SA_USER), ['IAM_OWNER']);
    await finalizeProdBootstrap({ ...deps, adminAlreadyRetired: true });
    expect(removed).toEqual(['/zitadel/admin/admin.pat']);
  });

  it('with --admin-already-retired, refuses when the first admin was not recorded as bootstrap-made', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.remove(api.userIdOf(ADMIN_USERNAME));
    await expect(
      finalizeProdBootstrap({
        ...deps,
        adminAlreadyRetired: true,
        bootstrap: { ...deps.bootstrap, recordedFirstAdminUserId: undefined },
      }),
    ).rejects.toThrow(/still hold IAM_OWNER/);
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);
  });

  it('revokes every provisioner PAT except the saved one, before deactivating the service account', async () => {
    const { api, files, logs, deps } = await finalizeDeps();
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    const savedId = parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN_ID'];
    api.pats.set(provisionerId, [
      ...(api.pats.get(provisionerId) ?? []),
      { id: 'old-pat-1' },
      { id: 'old-pat-2' },
    ]);
    const saDeactivatedAt: number[] = [];
    const deactivateUser = api.deactivateUser.bind(api);
    api.deactivateUser = (userId) => {
      if (userId === api.userIdOf(BOOTSTRAP_SA_USER)) saDeactivatedAt.push(api.removedPats.length);
      return deactivateUser(userId);
    };
    const done = await finalizeProdBootstrap(deps);
    expect(api.pats.get(provisionerId)?.map((p) => p.id)).toEqual([savedId]);
    expect(saDeactivatedAt).toEqual([2]);
    expect(done).toContain(`revoked 2 old PAT(s) of ${PROVISIONER_USER}`);
    expect(logs.join('\n')).not.toContain('pat-token-secret');
  });

  it('records the id and the sha256 of the provisioner PAT it mints, never the value, and then revokes the others', async () => {
    const { api, files, deps } = await finalizeDeps();
    const saved = parseEnv(await files.read(API_ENV_FILE));
    const value = saved['ZITADEL_PROVISIONER_TOKEN'] ?? '';
    const stateText = (await files.read(STATE_FILE)) ?? '';
    expect(parseEnv(stateText)).toMatchObject({
      PROVISIONER_TOKEN_ID: saved['ZITADEL_PROVISIONER_TOKEN_ID'],
      PROVISIONER_TOKEN_SHA256: sha256(value),
    });
    expect(stateText).not.toContain(value);
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    api.pats.set(provisionerId, [...(api.pats.get(provisionerId) ?? []), { id: 'old-pat-1' }]);
    expect(await finalizeProdBootstrap(deps)).toContain(
      `revoked 1 old PAT(s) of ${PROVISIONER_USER}`,
    );
    expect(api.pats.get(provisionerId)?.map((p) => p.id)).toEqual([
      saved['ZITADEL_PROVISIONER_TOKEN_ID'],
    ]);
  });

  it('keeps admin.pat if the saved token changes just before service account deactivation', async () => {
    const { api, files, removed, deps } = await finalizeDeps();
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    api.pats.set(provisionerId, [...(api.pats.get(provisionerId) ?? []), { id: 'old-pat' }]);
    const listPats = api.listPats.bind(api);
    vi.spyOn(api, 'listPats').mockImplementation(async (userId) => {
      if (userId === api.userIdOf(BOOTSTRAP_SA_USER)) {
        const saved = parseEnv(await files.read(API_ENV_FILE));
        await files.write(
          API_ENV_FILE,
          renderEnv({ ...saved, ZITADEL_PROVISIONER_TOKEN: 'changed' }),
        );
      }
      return listPats(userId);
    });
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(
      /saved provisioner PAT.*changed.*Done so far:.*retired first-instance admin.*revoked 1 old PAT.*admin\.pat.*kept/i,
    );
    expect(api.removedPats).toEqual(['old-pat']);
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(false);
    expect(removed).toEqual([]);
  });

  it('keeps the service account and admin.pat when the saved provisioner PAT fails its re-check after the revocation', async () => {
    const { api, removed, deps } = await finalizeDeps();
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    api.pats.set(provisionerId, [...(api.pats.get(provisionerId) ?? []), { id: 'old-pat-1' }]);
    let checks = 0;
    const error = await finalizeProdBootstrap({
      ...deps,
      whoAmIWithToken: (token: string) =>
        ++checks === 1
          ? api.whoAmIWithToken(token)
          : Promise.reject(new ZitadelError('/auth/v1/users/me', 401, 'unauthenticated')),
    }).then(
      () => '',
      (e: Error) => e.message,
    );
    expect(checks).toBe(2);
    expect(error).toMatch(/no longer authenticates as/);
    expect(error).toMatch(/admin\.pat (is|are) kept/);
    expect(api.removedPats).toEqual(['old-pat-1']);
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(false);
    expect(removed).toEqual([]);
  });

  it('keeps the service account and admin.pat while a revoked provisioner PAT is still listed', async () => {
    const { api, removed, deps } = await finalizeDeps();
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    api.pats.set(provisionerId, [...(api.pats.get(provisionerId) ?? []), { id: 'old-pat-1' }]);
    // A list that lags the revocation: the re-check could still pass on a token that is about to stop working.
    const listAllPats = api.listAllPats.bind(api);
    api.listAllPats = async (userId) => [
      ...(await listAllPats(userId)),
      ...(userId === provisionerId && api.removedPats.includes('old-pat-1')
        ? [{ id: 'old-pat-1' }]
        : []),
    ];
    const error = await finalizeProdBootstrap(deps).then(
      () => '',
      (e: Error) => e.message,
    );
    expect(error).toMatch(/still lists/);
    expect(error).toMatch(/admin\.pat (is|are) kept/);
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(false);
    expect(removed).toEqual([]);
  });

  it('treats a 404 for an old provisioner PAT as already revoked, as on a finalize rerun after a lagging list', async () => {
    const { api, removed, deps } = await finalizeDeps();
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    api.pats.set(provisionerId, [...(api.pats.get(provisionerId) ?? []), { id: 'old-pat-1' }]);
    // The earlier run revoked it; ZITADEL's list still showed it, and the revoke now answers 404.
    const removePat = api.removePat.bind(api);
    api.removePat = async (userId, tokenId) => {
      await removePat(userId, tokenId);
      if (tokenId === 'old-pat-1') throw new ZitadelError('/pats', 404, 'not found');
    };
    const done = await finalizeProdBootstrap(deps);
    expect(done).toContain(`revoked 1 old PAT(s) of ${PROVISIONER_USER}`);
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(true);
    expect(removed.length).toBeGreaterThan(0);
  });

  it.each([
    ['the state file records the kept PAT', false],
    ['the state file records no mint', true],
  ])(
    'refuses, revoking nothing and keeping admin.pat, when the saved value is the live PAT it would revoke and %s',
    async (_label, forgetMint) => {
      const { api, files, removed, deps } = await finalizeDeps();
      const provisionerId = api.userIdOf(PROVISIONER_USER);
      // Two live PATs for the provisioner: the saved value is an earlier mint's, the saved id the newer one.
      const stale = await api.addPat(provisionerId, '2027-11-01T00:00:00Z');
      await files.write(
        API_ENV_FILE,
        renderEnv({
          ...parseEnv(await files.read(API_ENV_FILE)),
          ZITADEL_PROVISIONER_TOKEN: stale.token,
        }),
      );
      if (forgetMint) {
        const {
          PROVISIONER_TOKEN_ID: _id,
          PROVISIONER_TOKEN_SHA256: _sha,
          ...rest
        } = parseEnv(await files.read(STATE_FILE));
        await files.write(STATE_FILE, renderEnv(rest));
      }
      const before = api.mutations;
      const error = await finalizeProdBootstrap(deps).then(
        () => '',
        (e: Error) => e.message,
      );
      expect(error).toMatch(/run bootstrap-prod again/i);
      expect(error).toMatch(/Nothing was retired or revoked/);
      expect(error).not.toContain(stale.token);
      expect(api.mutations).toBe(before);
      expect(api.removedPats).toEqual([]);
      expect(api.deactivated.size).toBe(0);
      expect(removed).toEqual([]);
    },
  );

  it.each([
    ['a value ZITADEL rejects (401)', (_api: FakeProdZitadel) => 'hand-repaired-wrong-value'],
    [
      'a value that authenticates as another account',
      (api: FakeProdZitadel) => {
        api.tokenOwners.set('someone-elses-token', {
          userId: api.userIdOf(BOOTSTRAP_SA_USER),
          tokenId: 'sa-pat-1',
        });
        return 'someone-elses-token';
      },
    ],
    [
      'a value whose check fails on the network',
      (api: FakeProdZitadel) => {
        api.whoAmIWithToken = () => Promise.reject(new Error('connect ECONNREFUSED'));
        return 'any-value';
      },
    ],
  ])(
    'refuses, retiring and revoking nothing and keeping admin.pat, when the saved provisioner PAT id is listed but the saved token is %s',
    async (_label, corrupt) => {
      const { api, files, removed, deps } = await finalizeDeps();
      const value = corrupt(api);
      await files.write(
        API_ENV_FILE,
        renderEnv({
          ...parseEnv(await files.read(API_ENV_FILE)),
          ZITADEL_PROVISIONER_TOKEN: value,
        }),
      );
      const before = api.mutations;
      const error = await finalizeProdBootstrap(deps).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(String(error)).toMatch(/saved provisioner PAT .* does not authenticate as/);
      expect(String(error)).not.toContain(value);
      expect(api.mutations).toBe(before);
      expect(api.deactivated.size).toBe(0);
      expect(api.removedPats).toEqual([]);
      expect(removed).toEqual([]);
    },
  );

  it('refuses, revoking nothing, when the saved provisioner PAT id is unknown', async () => {
    const { api, removed, deps } = await finalizeDeps();
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    api.pats.set(provisionerId, [...(api.pats.get(provisionerId) ?? []), { id: 'old-pat-1' }]);
    await expect(
      finalizeProdBootstrap({
        ...deps,
        bootstrap: { ...deps.bootstrap, provisionerTokenId: undefined },
      }),
    ).rejects.toThrow(/ZITADEL_PROVISIONER_TOKEN_ID/);
    expect(api.removedPats).toEqual([]);
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);
  });

  it('stops before retiring or revoking anything when its own bootstrap run minted a provisioner PAT', async () => {
    const { api, files, removed, deps, bootstrapDeps } = await finalizeDeps();
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    const inUse = parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN_ID'];
    api.pats.set(provisionerId, [{ id: inUse!, expirationDate: '2026-12-10T10:00:00Z' }]);
    const rerun = await runProdBootstrap(bootstrapDeps);
    expect(rerun.changes.join('\n')).toMatch(/issued a PAT/);
    await expect(finalizeProdBootstrap({ ...deps, bootstrap: rerun })).rejects.toThrow(
      /recreate api and worker/,
    );
    expect(api.pats.get(provisionerId)?.map((p) => p.id)).toContain(inUse);
    expect(api.removedPats).toEqual([]);
    expect(api.deactivated.size).toBe(0);
    expect(removed).toEqual([]);
  });

  it('refuses a finalize retry after a mint until --api-recreated says api and worker hold the saved PAT', async () => {
    const { api, files, logs, deps: bootstrapDeps } = setup();
    const removed: string[] = [];
    const finalize = (
      bootstrap: Awaited<ReturnType<typeof runProdBootstrap>>,
      apiRecreated = false,
    ) =>
      finalizeProdBootstrap({
        api,
        files,
        whoAmIWithToken: (token: string) => api.whoAmIWithToken(token),
        bootstrap,
        adminUsername: ADMIN_USERNAME,
        apiRecreated,
        patFile: '/zitadel/admin/admin.pat',
        retireWaitMs: 0,
        removeFile: (path: string) => {
          removed.push(path);
          return Promise.resolve();
        },
        log: (line: string) => logs.push(line),
      });
    const first = await runProdBootstrap(bootstrapDeps);
    expect(first.provisionerTokenMinted).toBe(true);
    const provisionerId = api.userIdOf(PROVISIONER_USER);
    const savedId = parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN_ID'];
    // The PAT the running api and worker started with, before this bootstrap minted the saved one.
    api.pats.set(provisionerId, [
      { id: 'pat-held-by-api' },
      ...(api.pats.get(provisionerId) ?? []),
    ]);
    const untouched = () => {
      expect(api.removedPats).toEqual([]);
      expect(api.deactivated.size).toBe(0);
      expect(removed).toEqual([]);
    };

    const firstRefusal = await finalize(first).then(
      () => '',
      (error: Error) => error.message,
    );
    expect(firstRefusal).toMatch(/recreate api and worker/);
    untouched();

    // The operator runs finalize again without recreating api and worker: the saved PAT is reused, not minted.
    const second = await runProdBootstrap(bootstrapDeps);
    expect(second.provisionerTokenMinted).toBe(false);
    const retryRefusal = await finalize(second).then(
      () => '',
      (error: Error) => error.message,
    );
    expect(retryRefusal).toMatch(/up -d --force-recreate api worker/);
    expect(retryRefusal).toMatch(/--api-recreated/);
    expect(firstRefusal).toMatch(/--api-recreated/);
    untouched();

    const done = await finalize(second, true);
    expect(done).toContain(`revoked 1 old PAT(s) of ${PROVISIONER_USER}`);
    expect(api.pats.get(provisionerId)?.map((p) => p.id)).toEqual([savedId]);
  });

  describe('with no record of the mint (state from an older release, a restored backup, or overlapping runs)', () => {
    async function afterUnrecordedMint(extraPats: { id: string }[]) {
      const ctx = setup();
      const first = await runProdBootstrap(ctx.deps);
      expect(first.provisionerTokenMinted).toBe(true);
      const {
        PROVISIONER_TOKEN_ID: _id,
        PROVISIONER_TOKEN_SHA256: _sha,
        ...unrecorded
      } = parseEnv(await ctx.files.read(STATE_FILE));
      await ctx.files.write(STATE_FILE, renderEnv(unrecorded));
      const provisionerId = ctx.api.userIdOf(PROVISIONER_USER);
      ctx.api.pats.set(provisionerId, [...extraPats, ...(ctx.api.pats.get(provisionerId) ?? [])]);
      // A later run by a release that recorded no mint: it reused the saved PAT.
      const second = { ...first, provisionerTokenMinted: false };
      const removed: string[] = [];
      const finalize = (apiRecreated: boolean) =>
        finalizeProdBootstrap({
          api: ctx.api,
          files: ctx.files,
          whoAmIWithToken: (token: string) => ctx.api.whoAmIWithToken(token),
          bootstrap: second,
          adminUsername: ADMIN_USERNAME,
          apiRecreated,
          patFile: '/zitadel/admin/admin.pat',
          retireWaitMs: 0,
          removeFile: (path: string) => {
            removed.push(path);
            return Promise.resolve();
          },
          log: (line: string) => ctx.logs.push(line),
        });
      return { ...ctx, provisionerId, removed, finalize };
    }

    it('refuses to revoke another provisioner PAT without --api-recreated', async () => {
      const { api, removed, finalize } = await afterUnrecordedMint([{ id: 'pat-held-by-api' }]);
      const refusal = await finalize(false).then(
        () => '',
        (error: Error) => error.message,
      );
      expect(refusal).toMatch(/up -d --force-recreate api worker/);
      expect(refusal).toMatch(/--api-recreated/);
      expect(api.removedPats).toEqual([]);
      expect(api.deactivated.size).toBe(0);
      expect(removed).toEqual([]);
    });

    it('refuses it even with --api-recreated until bootstrap records a fresh mint, and needs neither when there is nothing to revoke', async () => {
      const held = await afterUnrecordedMint([{ id: 'pat-held-by-api' }]);
      const refusal = await held.finalize(true).then(
        () => '',
        (error: Error) => error.message,
      );
      expect(refusal).toMatch(/records no mint/);
      expect(refusal).toMatch(/Run bootstrap-prod again \(it mints and records a new PAT\)/);
      expect(held.api.removedPats).toEqual([]);
      expect(held.api.deactivated.size).toBe(0);
      expect(held.removed).toEqual([]);
      const alone = await afterUnrecordedMint([]);
      expect(await alone.finalize(false)).not.toContainEqual(
        expect.stringMatching(/revoked .* old PAT/),
      );
      expect(alone.removed).toEqual(['/zitadel/admin/admin.pat']);
    });
  });

  it('refuses to revoke provisioner PATs when the saved one is not among them', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.pats.set(api.userIdOf(PROVISIONER_USER), [{ id: 'someone-elses-pat' }]);
    await expect(finalizeProdBootstrap(deps)).rejects.toThrow(/not among/);
    expect(api.removedPats).toEqual([]);
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(false);
    expect(removed).toEqual([]);
  });

  it('with --admin-already-retired, scans the IAM_OWNERs even when the recorded admin is still there', async () => {
    const { api, removed, deps } = await finalizeDeps();
    api.iamMembers.set(api.userIdOf(ADMIN_USERNAME), ['IAM_OWNER']);
    const rogue = api.preexisting(STAFF, 'someone@techrida.com');
    api.iamMembers.set(rogue, ['IAM_OWNER']);
    await expect(finalizeProdBootstrap({ ...deps, adminAlreadyRetired: true })).rejects.toThrow(
      /still hold IAM_OWNER/,
    );
    expect(api.deactivated.has(api.userIdOf(BOOTSTRAP_SA_USER))).toBe(false);
    expect(removed).toEqual([]);

    api.iamMembers.delete(rogue);
    await finalizeProdBootstrap({ ...deps, adminAlreadyRetired: true });
    expect(api.deactivated.has(api.userIdOf(ADMIN_USERNAME))).toBe(true);
    expect(removed).toEqual(['/zitadel/admin/admin.pat']);
  });

  it.each([
    ['is not found', () => Promise.resolve(undefined)],
    [
      'fails',
      () => Promise.reject(new ZitadelError('/zitadel.user.v2.UserService/ListUsers', 503, 'x')),
    ],
  ])(
    'with --admin-already-retired, refuses when the lookup of an IAM_OWNER %s',
    async (_label, lookup) => {
      const { api, removed, deps } = await finalizeDeps();
      api.remove(api.userIdOf(ADMIN_USERNAME));
      api.iamMembers.set('ghost-owner', ['IAM_OWNER']);
      const findUserById = api.findUserById.bind(api);
      api.findUserById = (userId) => (userId === 'ghost-owner' ? lookup() : findUserById(userId));
      await expect(finalizeProdBootstrap({ ...deps, adminAlreadyRetired: true })).rejects.toThrow(
        /ghost-owner/,
      );
      expect(api.deactivated.size).toBe(0);
      expect(removed).toEqual([]);
    },
  );

  it('has a role list that still contains the founder role', () => {
    expect(PROJECT_ROLES).toContain(FIRST_ADMIN_ROLE);
  });
});

describe('first admin password on the command line', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses --admin-password before reading any file or calling ZITADEL', async () => {
    vi.stubEnv('OIDC_ISSUER', 'https://auth.bos.techrida.com');
    vi.stubEnv('WORKSPACE_PUBLIC_URL', 'https://app.bos.techrida.com');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.bos.techrida.com');
    vi.stubEnv('ZITADEL_ADMIN_PAT_FILE', '/nonexistent/admin.pat');
    vi.stubEnv('BOS_FIRST_ADMIN_EMAIL', ADMIN_EMAIL);
    for (const argv of [
      ['--admin-password', ADMIN_PASSWORD],
      [`--admin-password=${ADMIN_PASSWORD}`],
    ]) {
      const error = await main(argv).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(String(error)).toMatch(/--admin-password is no longer accepted/);
      expect(String(error)).not.toContain(ADMIN_PASSWORD);
    }
  });

  it('reads --admin-password-file (trailing newline trimmed, - for stdin), else BOS_FIRST_ADMIN_PASSWORD', async () => {
    const read = (bootstrapProd as Record<string, unknown>)['firstAdminFromCli'];
    expect(read).toBeTypeOf('function');
    const firstAdminFromCli = read as typeof bootstrapProd.firstAdminFromCli;
    const env = {
      BOS_FIRST_ADMIN_EMAIL: ADMIN_EMAIL,
      BOS_FIRST_ADMIN_GIVEN_NAME: 'Kuu',
      BOS_FIRST_ADMIN_FAMILY_NAME: 'Admin',
      BOS_FIRST_ADMIN_PASSWORD: 'From-Env-1!',
    };
    const reads: string[] = [];
    const readText = (path: string) => {
      reads.push(path);
      return Promise.resolve(`${ADMIN_PASSWORD}\n`);
    };
    expect(
      await firstAdminFromCli(['--admin-password-file', '/run/secrets/admin'], env, readText),
    ).toEqual({
      email: ADMIN_EMAIL,
      givenName: 'Kuu',
      familyName: 'Admin',
      password: ADMIN_PASSWORD,
    });
    expect((await firstAdminFromCli(['--admin-password-file=-'], env, readText))?.password).toBe(
      ADMIN_PASSWORD,
    );
    expect(reads).toEqual(['/run/secrets/admin', '-']);
    expect((await firstAdminFromCli([], env, readText))?.password).toBe('From-Env-1!');
    await expect(firstAdminFromCli(['--admin-password', 'x'], env, readText)).rejects.toThrow(
      /--admin-password-file/,
    );
  });

  it('refuses a password file that still holds a line break after the one trailing newline', async () => {
    const env = { BOS_FIRST_ADMIN_EMAIL: ADMIN_EMAIL };
    const fromFile = (content: string) =>
      bootstrapProd.firstAdminFromCli(['--admin-password-file', '-'], env, () =>
        Promise.resolve(content),
      );
    expect((await fromFile(`${ADMIN_PASSWORD}\r\n`))?.password).toBe(ADMIN_PASSWORD);
    for (const content of [
      `${ADMIN_PASSWORD}\n\n`,
      `${ADMIN_PASSWORD}\r`,
      `${ADMIN_PASSWORD}\r\n\r\n`,
      `\n${ADMIN_PASSWORD}`,
      `${ADMIN_PASSWORD}\nsecond line`,
    ]) {
      const error = await fromFile(content).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(error?.message).toMatch(/line break/);
      // The refusal never shows the password.
      expect(error?.message).not.toContain(ADMIN_PASSWORD);
    }
  });

  it('refuses a two-line admin password from a file or the environment, and any control character', async () => {
    const message =
      'admin password contains a line break or control character; pass exactly one line';
    const env = { BOS_FIRST_ADMIN_EMAIL: ADMIN_EMAIL };
    // A warm sudo cache leaves `sudo -S` its stdin line unread: the container then gets "<sudo pw>\n<admin pw>\n".
    await expect(
      bootstrapProd.firstAdminFromCli(['--admin-password-file', '-'], env, () =>
        Promise.resolve('a\nb\n'),
      ),
    ).rejects.toThrow(message);
    await expect(
      bootstrapProd.firstAdminFromCli(['--admin-password-file', '-'], env, () =>
        Promise.resolve(`${ADMIN_PASSWORD}\t\n`),
      ),
    ).rejects.toThrow(message);
    for (const bad of [
      'a\nb',
      `${ADMIN_PASSWORD}\n`,
      `${ADMIN_PASSWORD}\u0000`,
      `${ADMIN_PASSWORD}\u007f`,
      `${ADMIN_PASSWORD}\u0085x`,
      `${ADMIN_PASSWORD}\u2028x`,
      `${ADMIN_PASSWORD}\u2029x`,
    ]) {
      await expect(
        bootstrapProd.firstAdminFromCli([], { ...env, BOS_FIRST_ADMIN_PASSWORD: bad }, () =>
          Promise.reject(new Error('no file read expected')),
        ),
      ).rejects.toThrow(message);
    }
  });

  it('refuses an empty or whitespace-only admin password from a file, stdin or the environment', async () => {
    const message = 'bootstrap-prod refused: admin password is empty or only whitespace';
    const env = { BOS_FIRST_ADMIN_EMAIL: ADMIN_EMAIL };
    const noRead = () => Promise.reject(new Error('no file read expected'));
    for (const path of ['/run/secrets/admin', '-']) {
      for (const content of ['', '\n', '\r\n', '   \n', ' ']) {
        const error = await bootstrapProd
          .firstAdminFromCli(['--admin-password-file', path], env, () => Promise.resolve(content))
          .then(
            () => undefined,
            (e: unknown) => e as Error,
          );
        // Only the rule is named: nothing about the value, not even its length.
        expect(error?.message, JSON.stringify(content)).toBe(message);
      }
    }
    for (const bad of [' ', '   ', ' ']) {
      await expect(
        bootstrapProd.firstAdminFromCli([], { ...env, BOS_FIRST_ADMIN_PASSWORD: bad }, noRead),
      ).rejects.toThrow(message);
    }
    // compose.prod.yaml always passes BOS_FIRST_ADMIN_PASSWORD, empty when unset: later runs (webhook, finalize) give
    // no password on purpose, so an empty variable still means "none given".
    expect(
      (await bootstrapProd.firstAdminFromCli([], { ...env, BOS_FIRST_ADMIN_PASSWORD: '' }, noRead))
        ?.password,
    ).toBe('');
    expect((await bootstrapProd.firstAdminFromCli([], env, noRead))?.password).toBe('');
  });
});

describe('main after a finalize', () => {
  let dir: string | undefined;
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  /** A runtime dir and an admin.pat path that does not exist, as after a finalize deleted it. */
  async function withoutAdminPat(state: string | undefined) {
    const runtime = await mkdtemp(join(tmpdir(), 'bos-bootstrap-prod-'));
    dir = runtime;
    vi.stubEnv('OIDC_ISSUER', 'https://auth.bos.techrida.com');
    vi.stubEnv('WORKSPACE_PUBLIC_URL', 'https://app.bos.techrida.com');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.bos.techrida.com');
    vi.stubEnv('ZITADEL_ADMIN_PAT_FILE', join(runtime, 'admin.pat'));
    vi.stubEnv('BOS_RUNTIME_DIR', runtime);
    vi.stubEnv('BOS_FIRST_ADMIN_EMAIL', '');
    if (state !== undefined) await new DevDir(runtime).write(STATE_FILE, state);
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    return { runtime, lines };
  }

  it('refuses both modes before reading credentials when another run owns the lock', async () => {
    const { runtime } = await withoutAdminPat(undefined);
    const files = new DevDir(runtime);
    const path = join(runtime, 'bootstrap-prod.lock');
    await files.write('bootstrap-prod.lock', 'other run');
    vi.stubEnv('BOS_FIRST_ADMIN_EMAIL', ADMIN_EMAIL);
    const writes = vi.spyOn(DevDir.prototype, 'write');
    for (const args of [[], ['--finalize']]) {
      const error = await main([...args, '--admin-password-file', join(runtime, 'absent')]).then(
        () => '',
        (e: Error) => e.message,
      );
      expect(error).toContain(path);
      expect(error).toMatch(/another bootstrap-prod run may be in progress/i);
      expect(error).toContain('docker ps');
      expect(error).toMatch(/by hand|manually/i);
    }
    expect(writes).not.toHaveBeenCalled();
    expect(await readdir(runtime)).toEqual(['bootstrap-prod.lock']);
    expect(await files.read('bootstrap-prod.lock')).toBe('other run');
  });

  it.each([
    ['success', renderEnv({ FINALIZED_AT: NOW.toISOString() })],
    ['an error', undefined],
  ] as const)(
    'holds the lock while reading state and releases it after %s',
    async (_outcome, state) => {
      const { runtime } = await withoutAdminPat(state);
      const read = DevDir.prototype.read;
      let owner: string | undefined;
      vi.spyOn(DevDir.prototype, 'read').mockImplementation(async function (this: DevDir, name) {
        if (name === STATE_FILE) owner = await read.call(this, 'bootstrap-prod.lock');
        return read.call(this, name);
      });
      const run = main(['--finalize']);
      if (state) await expect(run).resolves.toBeUndefined();
      else await expect(run).rejects.toThrow(/admin PAT file .* is missing/);
      expect(owner).toBeDefined();
      const metadata = JSON.parse(owner ?? '{}') as { pid: number; hostname: string; time: string };
      expect(metadata.pid).toBe(process.pid);
      expect(metadata.hostname).toBeTruthy();
      expect(new Date(metadata.time).toISOString()).toBe(metadata.time);
      expect(await new DevDir(runtime).read('bootstrap-prod.lock')).toBeUndefined();
    },
  );

  it('says "already finalized" and succeeds, touching nothing, when the state file records the finalize', async () => {
    const state = renderEnv({
      FIRST_INSTANCE_ADMIN_USER_ID: 'user-1',
      FINALIZED_AT: NOW.toISOString(),
    });
    const { runtime, lines } = await withoutAdminPat(state);
    await expect(main(['--finalize'])).resolves.toBeUndefined();
    expect(lines.join('\n')).toMatch(/already finalized/);
    expect(await readdir(runtime)).toEqual([STATE_FILE]);
    expect(await new DevDir(runtime).read(STATE_FILE)).toBe(state);
  });

  it('still records the first-instance admin on the staff org after a finalize, from the state file (PROD-U29)', async () => {
    const state = renderEnv({
      FIRST_INSTANCE_ADMIN_USER_ID: 'user-1',
      FINALIZED_AT: NOW.toISOString(),
    });
    const { runtime, lines } = await withoutAdminPat(state);
    await new DevDir(runtime).write('zitadel.env', renderEnv({ ZITADEL_STAFF_ORG_ID: STAFF }));
    vi.stubEnv('DATABASE_MIGRATE_URL', 'postgres://owner@db/bos');
    const record = vi
      .spyOn(bootstrapProd.PgProdStore.prototype, 'recordFirstInstanceAdmin')
      .mockResolvedValue(true);

    await expect(main(['--finalize'])).resolves.toBeUndefined();

    expect(record).toHaveBeenCalledWith(STAFF, 'user-1', expect.any(String));
    expect(lines.join('\n')).toMatch(/recorded first-instance admin user-1 on the staff org/);
  });

  it('refuses a plain bootstrap run after finalize, so a forgotten admin.pat during renewal is not read as success', async () => {
    const state = renderEnv({
      FIRST_INSTANCE_ADMIN_USER_ID: 'user-1',
      FINALIZED_AT: NOW.toISOString(),
    });
    const { runtime } = await withoutAdminPat(state);
    const message = await main([]).then(
      () => '',
      (error: Error) => error.message,
    );
    expect(message).toMatch(/already finalized/);
    expect(message).toMatch(/admin\.pat/);
    expect(await readdir(runtime)).toEqual([STATE_FILE]);
  });

  it.each([
    ['no state file', undefined],
    ['a state file without the finalize marker', 'FIRST_INSTANCE_ADMIN_USER_ID=user-1\n'],
  ])(
    'fails with a clear message, not a raw ENOENT, when admin.pat is missing and there is %s',
    async (_label, state) => {
      const { runtime } = await withoutAdminPat(state);
      const message = await main(['--finalize']).then(
        () => '',
        (error: Error) => error.message,
      );
      expect(message).toMatch(/admin PAT file .*admin\.pat is missing/);
      expect(message).toMatch(/ZITADEL_ADMIN_PAT_FILE/);
      expect(message).not.toMatch(/^ENOENT/);
      expect(await readdir(runtime)).toEqual(state === undefined ? [] : [STATE_FILE]);
    },
  );
});
