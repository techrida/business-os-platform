// Production bootstrap of ZITADEL and the kernel rows (compose.prod.yaml service `bootstrap-prod`).
//
// The dev seed (index.ts) creates personas with known passwords, dev orgs, dev parties and k6 machine users. None
// of that may reach production, so this is a separate entry point that creates only what a real instance needs:
// the project and roles, the login and token policies, the workspace and portal apps, the provisioner, the
// webhook, the first real admin and the tenancy rows of the staff org.
//
// Same rules as the dev seed: look up first, create only what is missing, record every mutation in `changes`,
// and never print a password, secret, PAT or token. It refuses to touch a local or plain-http target, or an
// instance or database that already holds dev data, before its first write.
import { readFile, rm } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

import pg from 'pg';

import {
  ACCESS_TOKEN_LIFETIME,
  API_ENV_FILE,
  BOOTSTRAP_SA_USER,
  DEFAULT_ADMIN_USERNAME,
  FOUNDER_ORG_ROLE,
  LOADTEST_APPROVER_USER,
  LOADTEST_USER,
  PORTAL_APP_NAME,
  PORTAL_ENV_FILE,
  WORKSPACE_ENV_FILE,
  PROVISIONER_IAM_ROLES,
  PROVISIONER_PAT_LIFETIME_MS,
  PROVISIONER_ROLES,
  PROVISIONER_USER,
  PgTenancyStore,
  SEED_ENTITY,
  STAFF_IDP_ORG_NAME,
  WEBHOOK_TARGET_NAME,
  type EntitySeed,
  type PgConnect,
  type SeedApi,
  type TenancySeed,
  type TenancyStore,
} from './index.js';
import { DevDir, parseEnv, renderEnv, type DevFiles } from './outputs.js';
import { ensureClientSecret } from './oidc-client-secret.js';
import { ensureGrantTypes } from './oidc-grant-types.js';
import {
  APP_NAME,
  DEMO_STAFF_PERSONA_KEYS,
  EXTRA_CUSTOMERS,
  EXTRA_VENDORS,
  ORG_NAMES,
  PERSONAS,
  PROJECT_NAME,
  PROJECT_ROLES,
  personaUsername,
} from './personas.js';
import {
  EMAIL_LOGO,
  FORCE_MFA_POLICY,
  ZitadelClient,
  ZitadelError,
  createInternalHttpTransport,
  type AppInfo,
  type OrgLoginPolicyPatch,
  type UserInfo,
  type ZitadelIdentityApi,
  type ZitadelLoginV2Api,
  type SmtpSender,
  type ZitadelSmtpSenderApi,
  type ZitadelMessageTextApi,
  type ZitadelBrandingApi,
  type ZitadelPatRevokeApi,
  type ZitadelUserByIdApi,
} from './zitadel-client.js';

/** Remove trailing '/' without a backtracking regular expression on untrusted input. */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

/** The production webhook goes to the api container, never to a host-run dev API. */
export const PROD_WEBHOOK_URL = 'http://api:3001/v1/hooks/zitadel';
/** The project role of the first real admin. */
export const FIRST_ADMIN_ROLE = 'founder';
/**
 * The first real admin's instance role. Finalize retires the first-instance admin and deactivates the IAM_OWNER
 * bootstrap account, so without this nobody active could manage the instance afterwards.
 */
export const FIRST_ADMIN_IAM_ROLE = 'IAM_OWNER';
const ACTIVE_STATE = 'USER_STATE_ACTIVE';
const INACTIVE_STATE = 'USER_STATE_INACTIVE';
/**
 * What bootstrap-prod established itself, in BOS_RUNTIME_DIR next to the env files: user ids, the last provisioner
 * PAT mint (id and sha256) and the finalize time. A file of its own: no app loads it, and the ids must survive a
 * rename or an email change of the account they point at.
 */
export const STATE_FILE = 'bootstrap-prod.state';
const STATE_FIRST_INSTANCE_ADMIN = 'FIRST_INSTANCE_ADMIN_USER_ID';
const STATE_FIRST_ADMIN = 'FIRST_ADMIN_USER_ID';
/**
 * The id and the sha256 (hex) of the provisioner PAT bootstrap-prod last minted, never its value. They tie the value
 * saved in zitadel-api.env to the id next to it: both authenticate as the provisioner whenever it holds two live
 * PATs, and finalize keeps the one by id and revokes the rest.
 */
const STATE_PROVISIONER_TOKEN_ID = 'PROVISIONER_TOKEN_ID';
const STATE_PROVISIONER_TOKEN_SHA256 = 'PROVISIONER_TOKEN_SHA256';
const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');
/**
 * Set when finalize has retired the bootstrap accounts, just before it deletes admin.pat. A later run that finds
 * admin.pat gone and this set has nothing left to do; gone without it, something else removed the file.
 */
export const STATE_FINALIZED = 'FINALIZED_AT';
/** A saved provisioner PAT with less than this left is replaced rather than reused. */
const PROVISIONER_PAT_RENEW_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * The staff org's own login policy. ensureStaffLoginPolicy gives the staff org a custom policy, and a custom org
 * policy no longer follows the instance one, so forceMfa is pinned on it directly.
 */
export const STAFF_LOGIN_POLICY: Readonly<OrgLoginPolicyPatch> = {
  allowRegister: false,
  forceMfa: true,
  forceMfaLocalOnly: false,
  mfaInitSkipLifetime: '0s',
};
/** Party codes only the dev seed creates (SEED_PARTIES, EXTRA_VENDORS and the demo seed's DEMO_ORGS). */
export const DEV_PARTY_CODES = [
  'CUST-DEV',
  'VEND-DEV',
  'CUST-US-DEV',
  'VEND-IN-DEV',
  'VEND-DEV2',
  'VEND-DEVKYC',
  'CUST-BOOK',
  'VEND-NUTS',
] as const;
/** Org names only the demo seed creates (tools/seed-zitadel/src/demo/personas.ts). Kept literal: production never imports demo/. */
export const DEMO_ORG_NAMES = ['Bookish Traders Pvt Ltd', 'Nuts and Bolts Suppliers'] as const;
const DEV_EMAIL_DOMAIN = '@dev.bos.test';

/** Every ZITADEL call the production bootstrap makes. */
export type ProdApi = Pick<
  SeedApi,
  | 'getDefaultOrgId'
  | 'findOrgByName'
  | 'findProject'
  | 'createProject'
  | 'enableRoleAssertion'
  | 'enableAuthorizationRequired'
  | 'listProjectRoles'
  | 'addProjectRole'
  | 'findOidcApp'
  | 'createOidcApp'
  | 'generateOidcClientSecret'
  | 'setOidcAppSecretBasic'
  | 'setOidcAppRedirects'
  | 'setOidcAppGrantTypes'
  | 'findUser'
  | 'createHumanUser'
  | 'createMachineUser'
  | 'findAuthorization'
  | 'createAuthorization'
  | 'updateAuthorization'
  | 'listOrgMemberRoles'
  | 'addOrgMember'
  | 'listIamMemberRoles'
  | 'addIamMember'
  | 'ensureInstancePasswordReset'
  | 'ensureStaffLoginPolicy'
  | 'ensureOrgLoginPolicy'
  | 'addSecondFactor'
  | 'updateLoginPolicy'
  | 'updateOidcSettings'
  | 'addPat'
  | 'listPats'
  | 'listTargets'
  | 'createTarget'
  | 'setUserEventExecution'
  | 'deactivateUser'
> &
  ZitadelPatRevokeApi &
  ZitadelUserByIdApi &
  ZitadelIdentityApi &
  ZitadelMessageTextApi &
  ZitadelBrandingApi &
  ZitadelLoginV2Api &
  ZitadelSmtpSenderApi;

/** What is left of the dev seed in Postgres, if anything. */
export interface DevResidue {
  devUserEmails: string[];
  devPartyCodes: string[];
}

export interface ProdStore extends TenancyStore {
  findDevResidue(): Promise<DevResidue>;
}

export interface FirstAdminInput {
  email: string;
  givenName: string;
  familyName: string;
  /** Needed only when the user does not exist yet; an existing user's password is never changed. */
  password?: string;
}

/**
 * GET /auth/v1/users/me sent with `token` in place of admin.pat, through a client that differs from the main one
 * in the token only (same internal address and Host header).
 */
export type WhoAmIWithToken = (token: string) => Promise<UserInfo & { orgId: string }>;

export interface ProdBootstrapDeps {
  api: ProdApi;
  files: DevFiles;
  store: ProdStore;
  /** Proves the saved provisioner PAT value works before it is reused. */
  whoAmIWithToken: WhoAmIWithToken;
  log: (line: string) => void;
  issuer: string;
  workspaceUrl: string;
  portalUrl: string;
  /** Public entry URL (MCP setup hub / callback), e.g. https://bos.techrida.com. Defaults to the production host. */
  mcpPublicUrl?: string;
  /** The Host header sent to the internal ZITADEL address; must be the issuer's host. */
  hostHeader?: string;
  webhookUrl?: string;
  /** ZITADEL_SMTP_FROM / ZITADEL_SMTP_FROM_NAME for the active SMTP provider; unset leaves the sender alone. */
  smtpSender?: SmtpSender;
  /** Login name of the first-instance human admin (ZITADEL_ADMIN_USERNAME); its id is recorded for finalize. */
  firstInstanceAdminUsername?: string;
  firstAdmin?: FirstAdminInput;
  entity?: EntitySeed;
  now?: () => Date;
}

export interface ProdBootstrapResult {
  staffOrgId: string;
  firstAdminUserId: string | undefined;
  /** The login name finalize looks the first admin up by, to check that it is still active. */
  firstAdminEmail: string | undefined;
  /** The first-instance admin's id as recorded in STATE_FILE, the account finalize retires. */
  firstInstanceAdminUserId: string | undefined;
  /** The first admin's id when bootstrap-prod created that account itself (STATE_FILE), else undefined. */
  recordedFirstAdminUserId: string | undefined;
  provisionerUserId: string;
  /** The id of the provisioner PAT in zitadel-api.env, the one the running api and worker use. */
  provisionerTokenId: string | undefined;
  /** True when this run issued the provisioner PAT, which api and worker do not hold until they are recreated. */
  provisionerTokenMinted: boolean;
  changes: string[];
  warnings: string[];
}

// ---------------------------------------------------------------------------------------------- guards

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    LOCAL_HOSTS.has(h) || h.endsWith('.localhost') || h.endsWith('.local') || h.startsWith('127.')
  );
}

/**
 * Refuses anything that is not an https URL on a real host. There is no override: a local target is the dev
 * seed's job, and this tool must never be pointed at a developer stack by a copied .env (or the reverse).
 */
export function assertProdTarget(target: {
  issuer: string;
  workspaceUrl: string;
  portalUrl: string;
  mcpPublicUrl?: string | undefined;
  hostHeader?: string | undefined;
}): void {
  const hostOf = (label: string, value: string): string => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`bootstrap-prod refused: ${label} is not a URL`);
    }
    if (url.protocol !== 'https:') {
      throw new Error(`bootstrap-prod refused: ${label} must use https, not ${url.protocol}`);
    }
    if (isLocalHost(url.hostname)) {
      throw new Error(
        `bootstrap-prod refused: ${label} host ${url.hostname} is local. Use the dev seed (pnpm seed) for local stacks.`,
      );
    }
    return url.hostname.toLowerCase();
  };
  const issuerHost = hostOf('OIDC_ISSUER', target.issuer);
  hostOf('WORKSPACE_PUBLIC_URL', target.workspaceUrl);
  hostOf('PORTAL_PUBLIC_URL', target.portalUrl);
  if (target.mcpPublicUrl !== undefined) hostOf('MCP_PUBLIC_URL', target.mcpPublicUrl);
  if (target.hostHeader !== undefined && target.hostHeader.toLowerCase() !== issuerHost) {
    throw new Error(
      `bootstrap-prod refused: ZITADEL_HOST_HEADER ${target.hostHeader} is not the issuer host ${issuerHost}`,
    );
  }
}

/** Throws when the instance holds any dev org, dev persona or k6 machine user. */
export async function assertNoDevPersonasInZitadel(
  api: Pick<ProdApi, 'findOrgByName' | 'findUser'>,
  staffOrgId: string,
): Promise<void> {
  const found: string[] = [];
  for (const name of [
    ORG_NAMES.customer,
    ORG_NAMES.vendor,
    ...EXTRA_CUSTOMERS.map((c) => c.orgName),
    ...EXTRA_VENDORS.map((v) => v.orgName),
    ...DEMO_ORG_NAMES,
  ]) {
    if (await api.findOrgByName(name)) found.push(`org "${name}"`);
  }
  const usernames = [
    ...PERSONAS.map((p) => personaUsername(p.key)),
    ...DEMO_STAFF_PERSONA_KEYS.map(personaUsername),
    LOADTEST_USER,
    LOADTEST_APPROVER_USER,
  ];
  for (const username of usernames) {
    if (await api.findUser(staffOrgId, username)) found.push(`user ${username}`);
  }
  if (found.length > 0) {
    throw new Error(
      `bootstrap-prod refused: this ZITADEL instance holds dev seed data (${found.join(', ')}). ` +
        'A production instance must never have run the dev seed. Start from a fresh instance.',
    );
  }
}

/** Throws when Postgres holds any dev persona user or dev party. */
export async function assertNoDevPersonasInDb(
  store: Pick<ProdStore, 'findDevResidue'>,
): Promise<void> {
  const { devUserEmails, devPartyCodes } = await store.findDevResidue();
  if (devUserEmails.length > 0 || devPartyCodes.length > 0) {
    const parts = [
      ...(devUserEmails.length > 0 ? [`users ${devUserEmails.join(', ')}`] : []),
      ...(devPartyCodes.length > 0 ? [`parties ${devPartyCodes.join(', ')}`] : []),
    ];
    throw new Error(
      `bootstrap-prod refused: the database holds dev seed data (${parts.join('; ')}). ` +
        'Start from a fresh database.',
    );
  }
}

/** ZITADEL's default password policy: 8+ characters with upper and lower case, a digit and a symbol. */
export function passwordProblem(password: string): string | undefined {
  if (password.length < 8) return 'shorter than 8 characters';
  if (!/[A-Z]/.test(password)) return 'no upper-case letter';
  if (!/[a-z]/.test(password)) return 'no lower-case letter';
  if (!/[0-9]/.test(password)) return 'no digit';
  if (!/[^A-Za-z0-9]/.test(password)) return 'no symbol';
  return undefined;
}

function assertFirstAdminEmail(email: string): void {
  const at = email.lastIndexOf('@');
  const domain = at > 0 ? email.slice(at + 1).toLowerCase() : '';
  if (!domain || /\s/.test(email)) {
    throw new Error('bootstrap-prod refused: the first admin email is not an email address');
  }
  if (email.toLowerCase().endsWith(DEV_EMAIL_DOMAIN) || isLocalHost(domain)) {
    throw new Error(
      `bootstrap-prod refused: the first admin email uses the dev or local domain ${domain}`,
    );
  }
}

/**
 * An existing user under the first admin's email becomes ORG_OWNER and IAM_OWNER, so it must be that person:
 * a human, active, with the same email, and either that email verified or the account the one bootstrap-prod
 * itself created (its id recorded in STATE_FILE). Anyone can put an unverified address on a profile.
 */
function assertExistingAdminUsable(
  user: UserInfo,
  email: string,
  recordedId: string | undefined,
): void {
  // Each check needs positive evidence: a field ZITADEL did not report fails it.
  if (user.kind !== 'human') {
    throw new Error(
      `bootstrap-prod refused: the existing user ${email} is ${user.kind === 'machine' ? 'a machine user' : 'of an unknown kind'}, not a person`,
    );
  }
  if (user.state !== ACTIVE_STATE) {
    throw new Error(
      `bootstrap-prod refused: the existing user ${email} is ${user.state ?? 'in an unknown state'}, not active. ` +
        'Reactivate it in the ZITADEL console or pick another first admin.',
    );
  }
  if (user.email?.toLowerCase() !== email.toLowerCase()) {
    throw new Error(
      `bootstrap-prod refused: the existing user ${email} has a different or no email address on its profile`,
    );
  }
  if (user.emailVerified !== true && user.id !== recordedId) {
    throw new Error(
      `bootstrap-prod refused: the existing user ${email} was not created by bootstrap-prod and its email is not ` +
        'verified, so it is not made IAM_OWNER. Verify the email in the ZITADEL console or pick another first admin.',
    );
  }
}

/** Roles a member holds beyond the allowed ones. */
const extraRoles = (have: readonly string[] | undefined, allowed: readonly string[]): string[] =>
  (have ?? []).filter((role) => !allowed.includes(role));

// ---------------------------------------------------------------------------------------------- bootstrap

/** Sets `patch` in a KEY=value file and keeps every other key in it. */
async function mergeEnvFile(
  files: DevFiles,
  name: string,
  patch: Record<string, string>,
): Promise<boolean> {
  return files.write(name, renderEnv({ ...parseEnv(await files.read(name)), ...patch }));
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x) => b.includes(x));

/**
 * Why `token` does not authenticate as the provisioner machine user of the staff org, or undefined when it does.
 * The listed PAT id says nothing about the value next to it in zitadel-api.env (a manual repair or a restored file
 * can pair a right id with a wrong value), so only a call made with the value itself counts. Never names the value.
 */
async function provisionerTokenProblem(
  whoAmIWithToken: WhoAmIWithToken,
  token: string,
  provisionerUserId: string,
  staffOrgId: string,
): Promise<string | undefined> {
  let me: UserInfo & { orgId: string };
  try {
    me = await whoAmIWithToken(token);
  } catch (error) {
    return error instanceof ZitadelError
      ? `ZITADEL answered ${error.status} to it`
      : `checking it failed (${error instanceof Error ? error.message : String(error)})`;
  }
  if (me.id !== provisionerUserId || me.orgId !== staffOrgId || me.kind !== 'machine') {
    return `it authenticates as ${me.preferredLoginName || me.id} (${me.kind ?? 'unknown kind'}, org ${me.orgId}), not ${PROVISIONER_USER}`;
  }
  return undefined;
}

export async function runProdBootstrap(deps: ProdBootstrapDeps): Promise<ProdBootstrapResult> {
  const { api, files, store, log } = deps;
  const now = deps.now ?? (() => new Date());
  const correlationId = randomUUID();
  const changes: string[] = [];
  const warnings: string[] = [];
  const changed = (what: string): void => {
    changes.push(what);
    log(`  + ${what}`);
  };
  const warn = (what: string): void => {
    warnings.push(what);
    log(`  ! ${what}`);
  };

  // --- Guards, all before the first write. ---
  assertProdTarget(deps);
  const firstAdmin = deps.firstAdmin;
  if (firstAdmin) assertFirstAdminEmail(firstAdmin.email);
  const staffOrgId = await api.getDefaultOrgId();
  await assertNoDevPersonasInZitadel(api, staffOrgId);
  await assertNoDevPersonasInDb(store);
  const state = parseEnv(await files.read(STATE_FILE));
  const existingAdmin = firstAdmin ? await api.findUser(staffOrgId, firstAdmin.email) : undefined;
  if (firstAdmin && existingAdmin) {
    assertExistingAdminUsable(existingAdmin, firstAdmin.email, state[STATE_FIRST_ADMIN]);
  }
  if (firstAdmin && !existingAdmin) {
    if (!firstAdmin.password) {
      throw new Error(
        `bootstrap-prod refused: first admin ${firstAdmin.email} does not exist yet and no password was given ` +
          '(BOS_FIRST_ADMIN_PASSWORD, or --admin-password-file <path> with - for stdin).',
      );
    }
    const problem = passwordProblem(firstAdmin.password);
    if (problem) throw new Error(`bootstrap-prod refused: the first admin password has ${problem}`);
    if (!firstAdmin.givenName || !firstAdmin.familyName) {
      throw new Error(
        'bootstrap-prod refused: the first admin needs a given name and a family name',
      );
    }
  }
  // The provisioner's PAT goes into every api and worker container: refuse to issue or reuse it while the account
  // holds more than it needs (IAM_OWNER, ORG_OWNER, ...).
  const existingProvisioner = await api.findUser(staffOrgId, PROVISIONER_USER);
  if (existingProvisioner && existingProvisioner.kind !== 'machine') {
    throw new Error(
      `bootstrap-prod refused: the existing ${PROVISIONER_USER} is not a machine user, so it is granted no roles ` +
        'and its token is neither issued nor reused. Remove or rename that user in the ZITADEL console.',
    );
  }
  const provisionerOrgRoles = existingProvisioner
    ? await api.listOrgMemberRoles(staffOrgId, existingProvisioner.id)
    : undefined;
  const provisionerIamRoles = existingProvisioner
    ? await api.listIamMemberRoles(existingProvisioner.id)
    : undefined;
  const overprivileged = [
    ...extraRoles(provisionerOrgRoles, PROVISIONER_ROLES).map((r) => `${r} on the staff org`),
    ...extraRoles(provisionerIamRoles, PROVISIONER_IAM_ROLES).map((r) => `${r} on the instance`),
  ];
  if (overprivileged.length > 0) {
    throw new Error(
      `bootstrap-prod refused: ${PROVISIONER_USER} holds ${overprivileged.join(', ')}, more than it needs, so its ` +
        'token is neither issued nor reused. Remove those roles in the ZITADEL console, then run bootstrap-prod again.',
    );
  }

  // --- The first-instance admin, recorded by id the first time it is seen: finalize retires that account, whatever
  // it is called by then. ---
  let firstInstanceAdminUserId = state[STATE_FIRST_INSTANCE_ADMIN];
  const instanceAdminName = deps.firstInstanceAdminUsername;
  if (!firstInstanceAdminUserId && instanceAdminName && instanceAdminName !== BOOTSTRAP_SA_USER) {
    const found = await api.findUser(staffOrgId, instanceAdminName);
    if (
      found?.kind === 'human' &&
      found.id !== existingAdmin?.id &&
      found.id !== existingProvisioner?.id
    ) {
      await mergeEnvFile(files, STATE_FILE, { [STATE_FIRST_INSTANCE_ADMIN]: found.id });
      firstInstanceAdminUserId = found.id;
      changed(`recorded the id of first-instance admin ${instanceAdminName} in ${STATE_FILE}`);
    }
  }

  // --- Project, roles, role assertion, authorization required. ---
  const project = await api.findProject(staffOrgId, PROJECT_NAME);
  let projectId: string;
  if (!project) {
    projectId = await api.createProject(staffOrgId, PROJECT_NAME);
    changed(`created project "${PROJECT_NAME}"`);
  } else {
    projectId = project.id;
    if (!project.projectRoleAssertion) {
      await api.enableRoleAssertion(projectId);
      changed('enabled "assert roles on authentication"');
    }
    if (!project.authorizationRequired) {
      await api.enableAuthorizationRequired(projectId);
      changed('enabled "check for authorization on authentication"');
    }
  }
  const haveRoles = new Set(await api.listProjectRoles(projectId));
  for (const role of PROJECT_ROLES) {
    if (!haveRoles.has(role)) {
      await api.addProjectRole(projectId, role, role);
      changed(`added project role ${role}`);
    }
  }

  // --- Login and token policies. forceMfa is safe from the start: no user has signed in yet, and Login V2
  // walks the first admin through TOTP enrollment on the first sign-in. The instance gets TOTP and forceMfa
  // first: a custom staff policy created after that copies both, including the factor list it cannot update. ---
  if (await api.ensureInstancePasswordReset()) {
    changed('configured the instance login policy for private password reset');
  }
  if (await api.addSecondFactor('SECOND_FACTOR_TYPE_OTP')) {
    changed('allowed TOTP as a second factor in the login policy');
  }
  if (await api.updateLoginPolicy(FORCE_MFA_POLICY)) {
    changed('login policy: forceMfa on, MFA setup not skippable');
  }
  // Without it a sign-in that did not start from an app (invite or reset link) ends on Login V2's /signedin page,
  // which then has no way on.
  const signedInRedirect = `${deps.workspaceUrl}/`;
  if (await api.updateLoginPolicy({ defaultRedirectUri: signedInRedirect })) {
    changed(`login policy: sign-in without an app request continues to ${signedInRedirect}`);
  }
  if (await api.ensureStaffLoginPolicy(staffOrgId)) {
    changed('configured staff login policy for invitations and private password reset');
  }
  if (
    await api.ensureOrgLoginPolicy(staffOrgId, {
      ...STAFF_LOGIN_POLICY,
      defaultRedirectUri: signedInRedirect,
    })
  ) {
    changed('staff login policy: forceMfa on, MFA setup not skippable, no self-registration');
  }
  if (await api.updateOidcSettings({ accessTokenLifetime: ACCESS_TOKEN_LIFETIME })) {
    changed(`set OIDC access-token lifetime to ${ACCESS_TOKEN_LIFETIME}`);
  }
  // The compose DefaultInstance settings apply only when ZITADEL creates the instance; an older instance may lack them,
  // and then ZITADEL's own reset and verification links go to the v1 /ui/login pages the auth host answers with 404.
  const loginV2BaseUri = `${deps.issuer}/ui/v2/login/`;
  if (await api.ensureLoginV2(loginV2BaseUri)) {
    changed(`required Login V2 at ${loginV2BaseUri} for the instance`);
  }
  // Every key a notification looks up gets a value: ZITADEL logs a missed one with the reset code or OTP in it.
  // The texts and the label policy (colours, logo) are the Business OS look of every email ZITADEL sends.
  const messageTexts = await api.ensureMessageTexts();
  if (messageTexts.length > 0) {
    changed(`configured ${messageTexts.length} notification message text(s)`);
  }
  for (const change of await api.ensureLabelPolicy(EMAIL_LOGO))
    changed(`email branding: ${change}`);
  // The compose SMTP settings apply only when ZITADEL creates the instance, so a later sender change needs a write.
  if (deps.smtpSender) {
    const result = await api.ensureSmtpSender(deps.smtpSender);
    if (result === 'updated') {
      const { senderAddress, senderName } = deps.smtpSender;
      changed(
        `email sender: ZITADEL mail now comes from ${senderName ?? '(name unchanged)'} <${senderAddress ?? 'address unchanged'}>`,
      );
    } else if (result === 'no-active-smtp') {
      warn(
        'email sender: ZITADEL has no active SMTP provider, so ZITADEL_SMTP_FROM was not applied',
      );
    } else if (result === 'missing-sender') {
      warn(
        'email sender: not changed, because the result would have no sender address or name; set both ' +
          'ZITADEL_SMTP_FROM and ZITADEL_SMTP_FROM_NAME',
      );
    } else if (result === 'unsupported-auth') {
      warn(
        'email sender: the active SMTP provider signs in with OAuth or an unknown method; set its sender in the ZITADEL console instead',
      );
    }
  }

  // --- The workspace and portal OIDC apps (confidential PKCE clients, JWT access tokens). Each app's client secret
  // goes to the env file only its BFF reads; `extraEnv` is what else that file holds. ---
  const ensureApp = async (
    name: string,
    origin: string,
    envFile: string,
    extraEnv: (app: AppInfo) => Record<string, string>,
    extraRedirectUris: readonly string[] = [],
  ): Promise<AppInfo> => {
    const redirectUri = `${origin}/auth/callback`;
    const redirectUris = [redirectUri, ...extraRedirectUris];
    const postLogoutUri = `${origin}/`;
    const saved = parseEnv(await files.read(envFile))['OIDC_CLIENT_SECRET'];
    const secretFile = (app: AppInfo) => ({
      saved,
      save: async (secret: string) => {
        if (
          await files.write(envFile, renderEnv({ ...extraEnv(app), OIDC_CLIENT_SECRET: secret }))
        ) {
          changed(`wrote ${envFile}`);
        }
      },
    });
    const app = await api.findOidcApp(projectId, name);
    if (!app) {
      const created = await api.createOidcApp(projectId, {
        name,
        redirectUris,
        postLogoutRedirectUris: [postLogoutUri],
        developmentMode: false,
      });
      changed(`created OIDC app "${name}"`);
      await ensureClientSecret({
        api,
        projectId,
        name,
        app: created,
        ...secretFile(created),
        changed,
      });
      return created;
    }
    if (app.accessTokenType !== 'OIDC_TOKEN_TYPE_JWT') {
      throw new Error(
        `OIDC app "${name}" exists with access token type ${app.accessTokenType}, expected JWT. ` +
          'Switch it in the console (Token Settings), then run bootstrap-prod again.',
      );
    }
    await ensureGrantTypes({ api, projectId, name, app, changed });
    if (
      !sameSet(app.redirectUris, redirectUris) ||
      !sameSet(app.postLogoutRedirectUris, [postLogoutUri]) ||
      app.developmentMode === true
    ) {
      // Replace, never add: only the approved production URIs may receive codes, without development mode's
      // looser redirect checks. The MCP bridge callback is part of the Workspace app's approved list.
      await api.setOidcAppRedirects(projectId, app.id, {
        redirectUris,
        postLogoutRedirectUris: [postLogoutUri],
        developmentMode: false,
      });
      changed(
        `set OIDC app "${name}" to its approved production redirect URIs, development mode off`,
      );
    }
    await ensureClientSecret({ api, projectId, name, app, ...secretFile(app), changed });
    return app;
  };
  const workspaceApp = await ensureApp(
    APP_NAME,
    trimTrailingSlashes(deps.workspaceUrl),
    WORKSPACE_ENV_FILE,
    () => ({}),
    [`${trimTrailingSlashes(deps.mcpPublicUrl ?? 'https://bos.techrida.com')}/mcp/callback`],
  );
  const portalApp = await ensureApp(
    PORTAL_APP_NAME,
    trimTrailingSlashes(deps.portalUrl),
    PORTAL_ENV_FILE,
    (app) => ({ OIDC_CLIENT_ID: app.clientId }),
  );

  const ensureAuthorization = async (userId: string, roleKeys: string[], label: string) => {
    const existing = await api.findAuthorization(userId, projectId);
    if (!existing) {
      await api.createAuthorization(userId, projectId, staffOrgId, roleKeys);
      changed(`granted ${label} role ${roleKeys.join(',')}`);
    } else if (!sameSet(existing.roleKeys, roleKeys)) {
      await api.updateAuthorization(existing.id, roleKeys);
      changed(`set ${label} roles to ${roleKeys.join(',')}`);
    }
  };

  // --- The provisioner: org user manager on staff, IAM_ORG_MANAGER on the instance, never IAM_OWNER. ---
  let provisioner = existingProvisioner;
  if (!provisioner) {
    provisioner = await api.createMachineUser({
      orgId: staffOrgId,
      username: PROVISIONER_USER,
      name: 'Business OS provisioner',
      description:
        'Invites staff users and grants portal access. Org user manager on the staff org.',
    });
    changed(`created machine user ${PROVISIONER_USER}`);
  }
  const memberRoles = provisionerOrgRoles;
  if (memberRoles === undefined) {
    await api.addOrgMember(staffOrgId, provisioner.id, [...PROVISIONER_ROLES]);
    changed(`made ${PROVISIONER_USER} ${PROVISIONER_ROLES.join(' + ')} on the staff org`);
  } else {
    const missing = PROVISIONER_ROLES.filter((r) => !memberRoles.includes(r));
    if (missing.length > 0) {
      warn(
        `${PROVISIONER_USER} is a staff org member without ${missing.join(', ')}. Add the role in the ZITADEL ` +
          'console (Organization > Members), then run bootstrap-prod again.',
      );
    }
  }
  const iamRoles = provisionerIamRoles;
  if (iamRoles === undefined) {
    await api.addIamMember(provisioner.id, [...PROVISIONER_IAM_ROLES]);
    changed(`made ${PROVISIONER_USER} ${PROVISIONER_IAM_ROLES.join(' + ')} on the instance`);
  } else {
    const missing = PROVISIONER_IAM_ROLES.filter((r) => !iamRoles.includes(r));
    if (missing.length > 0) {
      warn(
        `${PROVISIONER_USER} is an instance member without ${missing.join(', ')}. Add the role in the ZITADEL ` +
          'console (Instance > Members), then run bootstrap-prod again.',
      );
    }
  }
  // ZITADEL shows a PAT once, so the saved one is reused, but only while ZITADEL still lists that very token (the id
  // saved with it) with a known expiry more than PROVISIONER_PAT_RENEW_MS away: a restored older zitadel-api.env can
  // hold a token revoked since, and an unknown expiry could be a token about to lapse in the running api. The value
  // itself must also authenticate as the provisioner: a listed id next to a wrong value would be reused for good.
  // Next to other PATs it must also be the mint STATE_FILE records, or finalize could not tell which of two live
  // PATs the value is (and refuses): then a fresh one is minted and recorded instead.
  const oldApiEnv = parseEnv(await files.read(API_ENV_FILE));
  const savedToken = oldApiEnv['ZITADEL_PROVISIONER_TOKEN'];
  const savedTokenId = oldApiEnv['ZITADEL_PROVISIONER_TOKEN_ID'];
  const provisionerPats = savedTokenId ? await api.listAllPats(provisioner.id, staffOrgId) : [];
  const savedPat = provisionerPats.find((p) => p.id === savedTokenId);
  const savedExpiry = savedPat?.expirationDate ?? oldApiEnv['ZITADEL_PROVISIONER_TOKEN_EXPIRES'];
  let provisionerToken: string;
  let provisionerTokenId: string | undefined;
  let provisionerTokenMinted = false;
  const expiresAt = savedExpiry === undefined ? Number.NaN : Date.parse(savedExpiry);
  const listedAndFresh =
    savedPat !== undefined && expiresAt > now().getTime() + PROVISIONER_PAT_RENEW_MS;
  const tokenProblem =
    savedToken && listedAndFresh
      ? await provisionerTokenProblem(deps.whoAmIWithToken, savedToken, provisioner.id, staffOrgId)
      : undefined;
  if (tokenProblem) log(`  saved ${PROVISIONER_USER} PAT not reused: ${tokenProblem}`);
  const tiedToItsId =
    provisionerPats.length === 1 ||
    (savedToken !== undefined &&
      state[STATE_PROVISIONER_TOKEN_ID] === savedTokenId &&
      state[STATE_PROVISIONER_TOKEN_SHA256] === sha256Hex(savedToken));
  const reusable = savedToken && listedAndFresh && !tokenProblem;
  if (reusable && !tiedToItsId) {
    log(
      `  saved ${PROVISIONER_USER} PAT not reused: ${PROVISIONER_USER} has other PATs, and ${STATE_FILE} does not ` +
        'record the saved one as the last mint',
    );
  }
  if (reusable && tiedToItsId) {
    provisionerToken = savedToken;
    provisionerTokenId = savedTokenId;
  } else {
    const expiry = new Date(now().getTime() + PROVISIONER_PAT_LIFETIME_MS).toISOString();
    const pat = await api.addPat(provisioner.id, expiry, staffOrgId);
    provisionerToken = pat.token;
    provisionerTokenId = pat.tokenId;
    provisionerTokenMinted = true;
    await mergeEnvFile(files, API_ENV_FILE, {
      ZITADEL_PROVISIONER_TOKEN: pat.token,
      ZITADEL_PROVISIONER_TOKEN_ID: pat.tokenId,
      ZITADEL_PROVISIONER_TOKEN_EXPIRES: expiry,
    });
    await mergeEnvFile(files, STATE_FILE, {
      [STATE_PROVISIONER_TOKEN_ID]: pat.tokenId,
      [STATE_PROVISIONER_TOKEN_SHA256]: sha256Hex(pat.token),
    });
    changed(`issued a PAT for ${PROVISIONER_USER} (expires ${expiry.slice(0, 10)})`);
  }

  // --- Actions v2: user events to the API. Not fatal: the 10-minute reconcile covers a missing webhook. ---
  const webhookUrl = deps.webhookUrl ?? PROD_WEBHOOK_URL;
  let signingKey = oldApiEnv['ZITADEL_ACTIONS_SIGNING_KEY'];
  try {
    let target = (await api.listTargets()).find((t) => t.name === WEBHOOK_TARGET_NAME);
    if (!target) {
      const created = await api.createTarget({
        name: WEBHOOK_TARGET_NAME,
        endpoint: webhookUrl,
        timeout: '10s',
        restAsync: {},
      });
      target = { id: created.id, name: WEBHOOK_TARGET_NAME, endpoint: webhookUrl };
      signingKey = created.signingKey;
      // ZITADEL shows the key only in this answer: on disk before any later call can fail.
      await mergeEnvFile(files, API_ENV_FILE, { ZITADEL_ACTIONS_SIGNING_KEY: signingKey });
      changed(`created Actions target ${WEBHOOK_TARGET_NAME} -> ${webhookUrl}`);
    } else {
      if (!signingKey) {
        warn(
          `Actions target ${WEBHOOK_TARGET_NAME} exists but ${API_ENV_FILE} has no ZITADEL_ACTIONS_SIGNING_KEY, ` +
            'so the API rejects every webhook. Delete the target in the ZITADEL console (Actions > Targets), ' +
            'then run bootstrap-prod again.',
        );
      }
      if (target.endpoint !== webhookUrl) {
        warn(
          `Actions target ${WEBHOOK_TARGET_NAME} points at ${target.endpoint}, not ${webhookUrl}. Delete the ` +
            'target in the ZITADEL console, then run bootstrap-prod again.',
        );
      }
    }
    const condition = await api.setUserEventExecution(target.id);
    log(`Actions execution condition accepted: ${JSON.stringify(condition)}`);
  } catch (error) {
    warn(
      `Actions webhook not set up (${error instanceof Error ? error.message : String(error)}). ` +
        'User changes reach app.users through the 10-minute reconcile instead.',
    );
  }

  // --- The first real admin: founder in the project, ORG_OWNER on the staff org, IAM_OWNER on the instance. ---
  let firstAdminUserId: string | undefined;
  let recordedFirstAdminUserId = state[STATE_FIRST_ADMIN];
  if (!firstAdmin) {
    warn(
      'no first admin given (BOS_FIRST_ADMIN_EMAIL, _GIVEN_NAME, _FAMILY_NAME, _PASSWORD). Nobody but the ' +
        'first-instance admin can sign in, so finalize is refused until one exists.',
    );
  } else {
    let user = existingAdmin;
    if (!user) {
      user = await api.createHumanUser({
        orgId: staffOrgId,
        username: firstAdmin.email,
        email: firstAdmin.email,
        givenName: firstAdmin.givenName,
        familyName: firstAdmin.familyName,
        // Checked above: a missing user always comes with a valid password.
        password: firstAdmin.password ?? '',
      });
      changed(`created first admin ${firstAdmin.email}`);
      // Recorded at once: on a re-run this id, not the email's verification, vouches for the account.
      await mergeEnvFile(files, STATE_FILE, { [STATE_FIRST_ADMIN]: user.id });
      recordedFirstAdminUserId = user.id;
    }
    firstAdminUserId = user.id;
    await ensureAuthorization(user.id, [FIRST_ADMIN_ROLE], `first admin ${firstAdmin.email}`);
    const roles = await api.listOrgMemberRoles(staffOrgId, user.id);
    if (roles === undefined) {
      await api.addOrgMember(staffOrgId, user.id, [FOUNDER_ORG_ROLE]);
      changed(`made first admin ${firstAdmin.email} ${FOUNDER_ORG_ROLE} on the staff org`);
    } else if (!roles.includes(FOUNDER_ORG_ROLE)) {
      warn(
        `first admin ${firstAdmin.email} is a staff org member without ${FOUNDER_ORG_ROLE}. Add it in the ` +
          'ZITADEL console (Organization > Members), then run bootstrap-prod again.',
      );
    }
    const iamRoles = await api.listIamMemberRoles(user.id);
    if (iamRoles === undefined) {
      await api.addIamMember(user.id, [FIRST_ADMIN_IAM_ROLE]);
      changed(`made first admin ${firstAdmin.email} ${FIRST_ADMIN_IAM_ROLE} on the instance`);
    } else if (!iamRoles.includes(FIRST_ADMIN_IAM_ROLE)) {
      warn(
        `first admin ${firstAdmin.email} is an instance member without ${FIRST_ADMIN_IAM_ROLE}. Add it in the ` +
          'ZITADEL console (Instance > Members), then run bootstrap-prod again.',
      );
    }
  }

  // --- Runtime env files (mode 0600). The token file first: it is the one ZITADEL cannot show again. ---
  const apiEnv: Record<string, string> = { ZITADEL_PROVISIONER_TOKEN: provisionerToken };
  if (signingKey) apiEnv['ZITADEL_ACTIONS_SIGNING_KEY'] = signingKey;
  if (await mergeEnvFile(files, API_ENV_FILE, apiEnv)) changed(`wrote ${API_ENV_FILE}`);
  const zitadelEnv = {
    OIDC_ISSUER: deps.issuer,
    OIDC_AUDIENCE: projectId,
    OIDC_CLIENT_ID: workspaceApp.clientId,
    // The two apps only: production has no load-test or perf clients.
    OIDC_ALLOWED_AZP: [workspaceApp.clientId, portalApp.clientId].join(','),
    ZITADEL_STAFF_ORG_ID: staffOrgId,
  };
  if (await files.write('zitadel.env', renderEnv(zitadelEnv))) changed('wrote zitadel.env');

  // --- Postgres: the entity and the staff IdP org, then the kernel rows. No dev parties, no dev people. ---
  const tenancy: TenancySeed = {
    entity: deps.entity ?? SEED_ENTITY,
    idpOrgs: [{ zitadelOrgId: staffOrgId, kind: 'staff', name: STAFF_IDP_ORG_NAME, party: null }],
    ...(firstInstanceAdminUserId ? { staffFirstInstanceAdminId: firstInstanceAdminUserId } : {}),
  };
  const dbChanges = await store.upsertTenancy(tenancy, correlationId);
  if (dbChanges > 0) changed(`upserted ${dbChanges} tenancy row(s) (entity, staff idp_org)`);
  const kernelChanges = await store.seedKernel(staffOrgId, correlationId);
  if (kernelChanges > 0)
    changed(`seeded ${kernelChanges} kernel row(s) (grants, workflows, INR peg)`);

  return {
    staffOrgId,
    firstAdminUserId,
    firstAdminEmail: firstAdmin?.email,
    firstInstanceAdminUserId,
    recordedFirstAdminUserId,
    provisionerUserId: provisioner.id,
    provisionerTokenId,
    provisionerTokenMinted,
    changes,
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------- finalize

export interface ProdFinalizeDeps {
  api: Pick<
    ProdApi,
    | 'findUser'
    | 'deactivateUser'
    | 'listOrgMemberRoles'
    | 'listIamMemberRoles'
    | 'listPats'
    | 'removePat'
    | 'findUserById'
    | 'whoAmI'
    | 'listIamMembers'
    | 'listAllPats'
  >;
  /** The runtime dir: the saved provisioner PAT in API_ENV_FILE. */
  files: DevFiles;
  /** Proves the saved provisioner PAT value works before anything that only the bootstrap token could undo. */
  whoAmIWithToken: WhoAmIWithToken;
  /** The bootstrap run that preceded this finalize, in the same process. */
  bootstrap: ProdBootstrapResult;
  /** Login name of the first-instance human admin (ZITADEL_ADMIN_USERNAME). */
  adminUsername: string;
  /**
   * `--admin-already-retired`: the operator states the first-instance admin is gone (deleted, or never recorded).
   * Only covers an admin that cannot be found; one that is found is still deactivated and checked.
   */
  adminAlreadyRetired?: boolean;
  /**
   * `--api-recreated`: the operator states api and worker were recreated after the last provisioner PAT mint, so they
   * hold the saved token. Needed whenever finalize would revoke another provisioner PAT.
   */
  apiRecreated?: boolean;
  /**
   * How long to wait for ZITADEL's lists to catch up: the retired admin shown inactive, and the revoked provisioner
   * PATs gone.
   */
  retireWaitMs?: number;
  patFile: string;
  removeFile: (path: string) => Promise<void>;
  log: (line: string) => void;
}

/**
 * The last production step: retire the first-instance human admin (a shared password from .env), deactivate the
 * IAM_OWNER bootstrap service account, revoke its tokens where ZITADEL still lets it, and delete admin.pat.
 * Refuses while the bootstrap has warnings (each one needs the bootstrap token to fix), and unless the first real
 * admin is active and holds ORG_OWNER on the staff org and IAM_OWNER on the instance, so someone can still manage
 * both afterwards. The first-instance admin is retired by the id bootstrap recorded in STATE_FILE, and the service
 * account is touched only once ZITADEL reports that admin inactive: without a recorded id, or when that id is gone,
 * it refuses unless `--admin-already-retired` is given. It revokes the provisioner's other PATs only with
 * `--api-recreated`, only when STATE_FILE's record of the last mint matches the saved id and value, and never in the
 * run that minted the saved one. Before the first change it signs in with the
 * saved provisioner PAT value and refuses unless that is the provisioner: afterwards no PAT could be minted again.
 * It signs in with it once more after revoking the others, once ZITADEL no longer lists them, and keeps the service
 * account and admin.pat if either does not happen.
 * Just before deleting admin.pat it sets STATE_FINALIZED in STATE_FILE, so a later run without admin.pat is a no-op.
 */
export async function finalizeProdBootstrap(deps: ProdFinalizeDeps): Promise<string[]> {
  const { api, bootstrap, adminUsername, patFile, removeFile, log } = deps;
  const { staffOrgId, firstAdminUserId, firstAdminEmail } = bootstrap;
  if (bootstrap.warnings.length > 0) {
    throw new Error(
      `--finalize refused: ${bootstrap.warnings.length} manual step(s) above still need the bootstrap token. ` +
        'Do them, run bootstrap-prod again, then finalize.',
    );
  }
  if (bootstrap.provisionerTokenMinted) {
    // Finalize revokes every other provisioner PAT, including the one api and worker still hold.
    throw new Error(
      `--finalize refused: this run issued a new PAT for ${PROVISIONER_USER} into ${API_ENV_FILE}, which api and worker ` +
        'do not use yet: recreate api and worker (`... up -d --force-recreate api worker`), then run ' +
        'finalize again with --api-recreated. Nothing was retired or revoked.',
    );
  }
  if (!firstAdminUserId || !firstAdminEmail) {
    throw new Error(
      '--finalize refused: no first admin exists to take over from the bootstrap accounts ' +
        '(keep BOS_FIRST_ADMIN_EMAIL set for --finalize).',
    );
  }
  const firstAdminUser = await api.findUser(staffOrgId, firstAdminEmail);
  if (!firstAdminUser || firstAdminUser.id !== firstAdminUserId) {
    throw new Error(`--finalize refused: the first admin ${firstAdminEmail} was not found again.`);
  }
  if (firstAdminUser.kind !== 'human') {
    throw new Error(`--finalize refused: the first admin ${firstAdminEmail} is not a human user.`);
  }
  if (firstAdminUser.state !== ACTIVE_STATE) {
    throw new Error(
      `--finalize refused: the first admin ${firstAdminEmail} is ${firstAdminUser.state ?? 'in an unknown state'}, not active.`,
    );
  }
  const ownerRoles = await api.listOrgMemberRoles(staffOrgId, firstAdminUserId);
  if (!ownerRoles?.includes(FOUNDER_ORG_ROLE)) {
    throw new Error(
      `--finalize refused: the first admin is not ${FOUNDER_ORG_ROLE} on the staff org.`,
    );
  }
  const instanceRoles = await api.listIamMemberRoles(firstAdminUserId);
  if (!instanceRoles?.includes(FIRST_ADMIN_IAM_ROLE)) {
    throw new Error(
      `--finalize refused: the first admin is not ${FIRST_ADMIN_IAM_ROLE} on the instance.`,
    );
  }
  // The account to retire is the one admin.pat authenticates as. A name alone could point at another account that
  // took over the name of a renamed bootstrap account, leaving the real IAM_OWNER token live.
  const me = await api.whoAmI();
  const account = await api.findUser(staffOrgId, BOOTSTRAP_SA_USER);
  if (!account) {
    // Deleting the token file without finding the account could leave a live IAM_OWNER token behind.
    throw new Error(
      `--finalize refused: ${BOOTSTRAP_SA_USER} was not found in the staff org, so its token file is kept.`,
    );
  }
  if (me.kind !== 'machine' || me.orgId !== staffOrgId || me.id !== account.id) {
    throw new Error(
      `--finalize refused: admin.pat authenticates as ${me.preferredLoginName || me.id} ` +
        `(${me.kind ?? 'unknown kind'}, org ${me.orgId}), not the ${BOOTSTRAP_SA_USER} machine user of the staff ` +
        'org, so nothing is deactivated and its token file is kept.',
    );
  }
  const keepTokenId = bootstrap.provisionerTokenId;
  if (!keepTokenId) {
    throw new Error(
      `--finalize refused: the id of the provisioner PAT in use (ZITADEL_PROVISIONER_TOKEN_ID in ${API_ENV_FILE}) ` +
        "is unknown, so the provisioner's older PATs cannot be told apart from it and none is revoked.",
    );
  }
  const provisionerPats = await api.listAllPats(bootstrap.provisionerUserId, staffOrgId);
  if (!provisionerPats.some((pat) => pat.id === keepTokenId)) {
    throw new Error(
      `--finalize refused: the saved provisioner PAT (ZITADEL_PROVISIONER_TOKEN_ID in ${API_ENV_FILE}) is not among ` +
        `the PATs ZITADEL lists for ${PROVISIONER_USER}, so none of them is revoked.`,
    );
  }
  // After finalize nothing can mint a provisioner PAT again, so the value api and worker load must be proven to work
  // as the provisioner now, not inferred from its id.
  const savedToken = parseEnv(await deps.files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN'];
  const tokenProblem = savedToken
    ? await provisionerTokenProblem(
        deps.whoAmIWithToken,
        savedToken,
        bootstrap.provisionerUserId,
        staffOrgId,
      )
    : `${API_ENV_FILE} holds none`;
  if (tokenProblem) {
    throw new Error(
      `--finalize refused: the saved provisioner PAT (ZITADEL_PROVISIONER_TOKEN in ${API_ENV_FILE}) does not ` +
        `authenticate as ${PROVISIONER_USER}: ${tokenProblem}. Nothing was retired or revoked, and admin.pat is kept. ` +
        'Run bootstrap-prod again (it mints a new PAT), recreate api and worker, then run finalize again with ' +
        '--api-recreated.',
    );
  }
  const oldPats = provisionerPats.filter((pat) => pat.id !== keepTokenId);
  // The check above proves the saved value is a live provisioner PAT, not that it is the one kept by id: with two
  // live PATs (an earlier mint's value next to a newer id), revoking the others could revoke the saved value itself.
  // Only the record of the mint ties the two together.
  const state = parseEnv(await deps.files.read(STATE_FILE));
  const mintedId = state[STATE_PROVISIONER_TOKEN_ID];
  const mintedSha = state[STATE_PROVISIONER_TOKEN_SHA256];
  const savedMatchesRecord =
    savedToken !== undefined && mintedId === keepTokenId && mintedSha === sha256Hex(savedToken);
  if (oldPats.length > 0 && !savedMatchesRecord) {
    throw new Error(
      `--finalize refused: ${PROVISIONER_USER} has ${oldPats.length} PAT(s) besides the one saved in ` +
        `${API_ENV_FILE}, and ` +
        (mintedId || mintedSha
          ? `the saved id and value are not the PAT bootstrap-prod last minted (recorded in ${STATE_FILE})`
          : `${STATE_FILE} records no mint to show the saved value is the PAT with the saved id`) +
        ', so revoking the others could revoke the saved one. Run bootstrap-prod again (it mints and records a new ' +
        'PAT), recreate api and worker (`... up -d --force-recreate api worker`), then run finalize again with ' +
        '--api-recreated. Nothing was retired or revoked, and admin.pat is kept.',
    );
  }
  // Finalize cannot see which PAT the running api and worker hold (a mint by an older release, a restored state file
  // or overlapping runs leave no reliable record here), so revoking any other one needs the operator's word.
  if (oldPats.length > 0 && !deps.apiRecreated) {
    throw new Error(
      `--finalize refused: ${PROVISIONER_USER} has ${oldPats.length} PAT(s) besides the one saved in ` +
        `${API_ENV_FILE}, and api and worker may still hold one of them. Recreate api and worker ` +
        '(`... up -d --force-recreate api worker`), then run finalize again with --api-recreated. Nothing was ' +
        'retired or revoked.',
    );
  }
  const done: string[] = [];

  // By the recorded id, whatever ZITADEL_ADMIN_USERNAME says now: a changed setting must not skip the retirement.
  const recordedId = bootstrap.firstInstanceAdminUserId;
  const admin = recordedId ? await api.findUserById(recordedId) : undefined;
  if (!admin && !deps.adminAlreadyRetired) {
    throw new Error(
      (recordedId
        ? `--finalize refused: the first-instance admin recorded in ${STATE_FILE} (id ${recordedId}) was not found. `
        : `--finalize refused: no id of the first-instance admin ${adminUsername} is recorded in ${STATE_FILE}. `) +
        'Make sure that account is deactivated or deleted in the ZITADEL console, then run finalize again with ' +
        '--admin-already-retired.',
    );
  }
  if (deps.adminAlreadyRetired) {
    // The flag is the operator's word only: before anything changes, check that no other person can still
    // administer the instance. Skipped: the first admin bootstrap-prod made, the account admin.pat is (checked
    // above), and the recorded first-instance admin when it was found (retired and re-read below).
    const allowed = bootstrap.recordedFirstAdminUserId;
    const stillOwners: string[] = [];
    const unchecked: string[] = [];
    for (const member of await api.listIamMembers()) {
      if (!member.roles.includes(FIRST_ADMIN_IAM_ROLE)) continue;
      if (member.userId === allowed || member.userId === me.id || member.userId === admin?.id)
        continue;
      let user: UserInfo | undefined;
      try {
        user = await api.findUserById(member.userId);
      } catch {
        user = undefined;
      }
      if (!user) unchecked.push(member.userId);
      else if (user.kind !== 'machine' && user.state !== INACTIVE_STATE) {
        stillOwners.push(user.preferredLoginName || user.id);
      }
    }
    if (unchecked.length > 0) {
      throw new Error(
        `--finalize refused: --admin-already-retired was given, but the ${FIRST_ADMIN_IAM_ROLE} member(s) ` +
          `${unchecked.join(', ')} could not be looked up, so they cannot be shown retired.`,
      );
    }
    if (stillOwners.length > 0) {
      throw new Error(
        `--finalize refused: --admin-already-retired was given, but ${stillOwners.join(', ')} still hold ` +
          `${FIRST_ADMIN_IAM_ROLE} and are not deactivated` +
          (allowed
            ? '. '
            : ` (${STATE_FILE} records no first admin made by bootstrap-prod, so the first admin counts too). `) +
          'Deactivate them or remove their IAM_OWNER role in the ZITADEL console first.',
      );
    }
  }
  if (!admin) {
    log(
      `finalize: first-instance admin not found; --admin-already-retired given, nothing to retire`,
    );
  } else if (admin.id === account.id || admin.id === firstAdminUserId) {
    throw new Error(
      `--finalize refused: the recorded first-instance admin resolves to the bootstrap account or the first admin.`,
    );
  } else {
    const deactivated = await api.deactivateUser(admin.id);
    // ListUsers reads a projection that can lag behind the deactivation.
    const deadline = Date.now() + (deps.retireWaitMs ?? 10_000);
    let state: string | undefined;
    for (;;) {
      state = (await api.findUserById(admin.id))?.state;
      if (state === INACTIVE_STATE || Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (state !== INACTIVE_STATE) {
      throw new Error(
        `--finalize refused: the first-instance admin ${adminUsername} is still ${state ?? 'in an unknown state'} ` +
          `after deactivation, so ${BOOTSTRAP_SA_USER} and its token file are kept.`,
      );
    }
    if (deactivated) done.push(`retired first-instance admin ${adminUsername} (deactivated)`);
    else log(`finalize: first-instance admin ${adminUsername} was already deactivated`);
  }

  // Older provisioner PATs (earlier mints, a restored backup's) stop working here, not at mint time, so a running api
  // keeps its token until it is recreated with the saved one. Needs the bootstrap token, so before deactivating it.
  for (const pat of oldPats) {
    try {
      await api.removePat(bootstrap.provisionerUserId, pat.id, staffOrgId);
    } catch (error) {
      // An earlier finalize revoked it and refused while the list still showed it: already gone.
      if (!(error instanceof ZitadelError && error.status === 404)) throw error;
      log(`finalize: PAT ${pat.id} of ${PROVISIONER_USER} was already revoked`);
    }
  }
  if (oldPats.length > 0) {
    done.push(`revoked ${oldPats.length} old PAT(s) of ${PROVISIONER_USER}`);
    // The last moment a broken provisioner token can still be repaired: once the account below is deactivated and
    // admin.pat deleted, nothing can mint another. The re-check proves little until ZITADEL shows the revocation, so
    // it waits for the list (a projection that can lag) to drop the revoked ids first.
    const revokedIds = new Set(oldPats.map((pat) => pat.id));
    const listDeadline = Date.now() + (deps.retireWaitMs ?? 10_000);
    let stillListed: number;
    for (;;) {
      const listed = await api.listAllPats(bootstrap.provisionerUserId, staffOrgId);
      stillListed = listed.filter((pat) => revokedIds.has(pat.id)).length;
      if (stillListed === 0 || Date.now() >= listDeadline) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (stillListed > 0) {
      throw new Error(
        `--finalize refused: ZITADEL still lists ${stillListed} revoked PAT(s) of ${PROVISIONER_USER}, so the saved ` +
          `one cannot be shown to work without them yet. Done so far: ${done.join('; ')}. ${BOOTSTRAP_SA_USER} and ` +
          'admin.pat are kept. Run finalize again with --api-recreated.',
      );
    }
    const afterProblem = await provisionerTokenProblem(
      deps.whoAmIWithToken,
      savedToken ?? '',
      bootstrap.provisionerUserId,
      staffOrgId,
    );
    if (afterProblem) {
      throw new Error(
        `--finalize refused: after the revocation the saved provisioner PAT (ZITADEL_PROVISIONER_TOKEN in ` +
          `${API_ENV_FILE}) no longer authenticates as ${PROVISIONER_USER}: ${afterProblem}. Done so far: ` +
          `${done.join('; ')}. ${BOOTSTRAP_SA_USER} and admin.pat are kept. Run bootstrap-prod again (it mints and ` +
          'records a new PAT), recreate api and worker, then run finalize again with --api-recreated.',
      );
    }
  }

  // List the tokens while the account can still authenticate; deactivating it ends that.
  const pats = await api.listPats(account.id, staffOrgId);
  const currentToken = parseEnv(await deps.files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN'];
  if (currentToken !== savedToken) {
    throw new Error(
      `--finalize refused: the saved provisioner PAT in ${API_ENV_FILE} changed after verification. ` +
        `Done so far: ${done.join('; ') || 'nothing'}. ${BOOTSTRAP_SA_USER} and admin.pat are kept. ` +
        'Run bootstrap-prod again, recreate api and worker, then run finalize again with --api-recreated.',
    );
  }
  if (await api.deactivateUser(account.id)) {
    done.push(`deactivated ${BOOTSTRAP_SA_USER}`);
  } else {
    log(`finalize: ${BOOTSTRAP_SA_USER} was already deactivated`);
  }
  // Best effort: the token that would authorise the revocation is the one just disabled, so 401/403 is expected.
  // A deactivated account's tokens no longer authenticate either way.
  for (const pat of pats) {
    try {
      await api.removePat(account.id, pat.id, staffOrgId);
      done.push(`revoked a PAT of ${BOOTSTRAP_SA_USER} (id ${pat.id})`);
    } catch (error) {
      const status = error instanceof ZitadelError ? error.status : undefined;
      log(
        status === 401 || status === 403
          ? `finalize: PAT ${pat.id} not revoked (answered ${status} after deactivation; it no longer authenticates)`
          : `finalize: PAT ${pat.id} not revoked (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }
  await mergeEnvFile(deps.files, STATE_FILE, { [STATE_FINALIZED]: new Date().toISOString() });
  await removeFile(patFile);
  done.push(`deleted ${patFile}`);
  return done;
}

// ---------------------------------------------------------------------------------------------- Postgres

/** The kernel store plus the dev-residue check, on the owner role (it sees every tenant's rows). */
export class PgProdStore extends PgTenancyStore implements ProdStore {
  constructor(private readonly open: PgConnect) {
    super(open);
  }

  static override fromUrl(connectionString: string): PgProdStore {
    return new PgProdStore(async () => {
      const client = new pg.Client({ connectionString });
      await client.connect();
      return { client, close: () => client.end() };
    });
  }

  async findDevResidue(): Promise<DevResidue> {
    const { client, close } = await this.open();
    try {
      const users = await client.query<{ email: string }>(
        'SELECT email FROM app.users WHERE email LIKE $1 ORDER BY email LIMIT 20',
        [`%${DEV_EMAIL_DOMAIN}`],
      );
      const parties = await client.query<{ code: string }>(
        'SELECT DISTINCT code FROM app.parties WHERE code = ANY($1::text[]) ORDER BY code',
        [[...DEV_PARTY_CODES]],
      );
      return {
        devUserEmails: users.rows.map((r) => r.email),
        devPartyCodes: parties.rows.map((r) => r.code),
      };
    } finally {
      await close();
    }
  }
}

// ---------------------------------------------------------------------------------------------- entry point

/** `--name value` or `--name=value`. */
function argValue(argv: readonly string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    if (arg === name) return argv[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function assertNoPasswordArgument(argv: readonly string[]): void {
  if (argv.some((arg) => arg === '--admin-password' || arg.startsWith('--admin-password='))) {
    throw new Error(
      'bootstrap-prod refused: --admin-password is no longer accepted (shell history and ps would show it). ' +
        'Use --admin-password-file <path> (- for stdin) or BOS_FIRST_ADMIN_PASSWORD.',
    );
  }
}

/**
 * The first admin from the command line and the environment. The password comes from a file (`-` is stdin) or
 * BOS_FIRST_ADMIN_PASSWORD, never from argv, where shell history and `ps` would show it.
 */
export async function firstAdminFromCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  readText: (path: string) => Promise<string>,
): Promise<FirstAdminInput | undefined> {
  assertNoPasswordArgument(argv);
  const email = argValue(argv, '--admin-email') ?? env['BOS_FIRST_ADMIN_EMAIL'] ?? '';
  if (!email) return undefined;
  const passwordFile = argValue(argv, '--admin-password-file');
  // A file's one trailing newline (LF or CRLF) ends the line and is not part of the password.
  const password =
    passwordFile === undefined
      ? (env['BOS_FIRST_ADMIN_PASSWORD'] ?? '')
      : (await readText(passwordFile)).replace(/\r?\n$/, '');
  // Anything else unprintable would land in a password nobody can type at sign-in. Seen on crestiaOS: a warm sudo
  // cache left `sudo -S` its stdin line unread, so the password became "<sudo password>\n<admin password>".
  // Unicode control characters (C0, DEL, C1) and the line and paragraph separators.
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(password)) {
    throw new Error(
      'bootstrap-prod refused: admin password contains a line break or control character; pass exactly one line',
    );
  }
  // A given password must hold something. compose.prod.yaml always sets BOS_FIRST_ADMIN_PASSWORD, empty when unset,
  // and the later runs give none on purpose, so only an empty variable means "none given"; a file never does.
  if ((passwordFile !== undefined || password !== '') && password.trim() === '') {
    throw new Error('bootstrap-prod refused: admin password is empty or only whitespace');
  }
  return {
    email,
    givenName: argValue(argv, '--admin-given-name') ?? env['BOS_FIRST_ADMIN_GIVEN_NAME'] ?? '',
    familyName: argValue(argv, '--admin-family-name') ?? env['BOS_FIRST_ADMIN_FAMILY_NAME'] ?? '',
    password,
  };
}

/** ZITADEL_SMTP_FROM and ZITADEL_SMTP_FROM_NAME; an empty one is left as ZITADEL has it. */
export function smtpSenderFromEnv(env: NodeJS.ProcessEnv): { smtpSender?: SmtpSender } {
  const senderAddress = env['ZITADEL_SMTP_FROM']?.trim();
  const senderName = env['ZITADEL_SMTP_FROM_NAME']?.trim();
  if (!senderAddress && !senderName) return {};
  return {
    smtpSender: {
      ...(senderAddress ? { senderAddress } : {}),
      ...(senderName ? { senderName } : {}),
    },
  };
}

/**
 * An install finalized before the app hid the first-instance admin (PROD-U29) records it on the staff org now: from the
 * id in STATE_FILE and the staff org in zitadel.env, with no ZITADEL call. Skipped when either or the database URL is
 * missing.
 */
async function recordFirstInstanceAdminAfterFinalize(
  files: DevFiles,
  state: Readonly<Record<string, string>>,
  databaseUrl: string | undefined,
): Promise<void> {
  const adminId = state[STATE_FIRST_INSTANCE_ADMIN];
  const staffOrgId = parseEnv(await files.read('zitadel.env'))['ZITADEL_STAFF_ORG_ID'];
  if (!adminId || !staffOrgId || !databaseUrl) {
    const missing = [
      adminId ? null : `${STATE_FIRST_INSTANCE_ADMIN} in the state file`,
      staffOrgId ? null : 'ZITADEL_STAFF_ORG_ID in zitadel.env',
      databaseUrl ? null : 'DATABASE_MIGRATE_URL',
    ].filter((m) => m !== null);
    console.warn(`first-instance admin not recorded: no ${missing.join(', ')}`);
    return;
  }
  const store = PgProdStore.fromUrl(databaseUrl);
  if (await store.recordFirstInstanceAdmin(staffOrgId, adminId, randomUUID())) {
    console.log(`recorded first-instance admin ${adminId} on the staff org`);
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const env = process.env;
  const issuer = trimTrailingSlashes(requiredEnv('OIDC_ISSUER'));
  const workspaceUrl = trimTrailingSlashes(requiredEnv('WORKSPACE_PUBLIC_URL'));
  const portalUrl = trimTrailingSlashes(requiredEnv('PORTAL_PUBLIC_URL'));
  const entryHost = env['ENTRY_HOST'] ?? 'bos.techrida.com';
  const mcpPublicUrl = trimTrailingSlashes(env['MCP_PUBLIC_URL']?.trim() || `https://${entryHost}`);
  const hostHeader = env['ZITADEL_HOST_HEADER'] || new URL(issuer).hostname;
  // First, before any file or network access.
  assertProdTarget({ issuer, workspaceUrl, portalUrl, mcpPublicUrl, hostHeader });

  assertNoPasswordArgument(argv);
  const files = new DevDir(requiredEnv('BOS_RUNTIME_DIR'));
  await files.withBootstrapLock(async () => {
    const firstAdmin = await firstAdminFromCli(argv, env, (path) =>
      path === '-' ? text(process.stdin) : readFile(path, 'utf8'),
    );
    const patFile = env['ZITADEL_ADMIN_PAT_FILE'] ?? '/zitadel/admin/admin.pat';
    let pat: string;
    try {
      pat = (await readFile(patFile, 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const state = parseEnv(await files.read(STATE_FILE));
      if (state[STATE_FINALIZED] && !argv.includes('--finalize')) {
        throw new Error(
          `bootstrap-prod refused: already finalized (${STATE_FINALIZED}=${state[STATE_FINALIZED]} in ${STATE_FILE}), ` +
            `and ${patFile} is gone. A bootstrap run after finalize needs a fresh admin.pat for a reactivated ` +
            'bos-bootstrap-sa (the token renewal procedure in the runbook).',
        );
      }
      if (state[STATE_FINALIZED]) {
        console.log(
          `already finalized (${STATE_FINALIZED}=${state[STATE_FINALIZED]} in ${STATE_FILE}): ` +
            `${patFile} was deleted by that finalize, so there is nothing left to do in ZITADEL`,
        );
        await recordFirstInstanceAdminAfterFinalize(files, state, env['DATABASE_MIGRATE_URL']);
        return;
      }
      throw new Error(
        `bootstrap-prod refused: the admin PAT file ${patFile} is missing, and ${STATE_FILE} records no finalize. ` +
          'Check ZITADEL_ADMIN_PAT_FILE ' +
          'and that the ZITADEL admin volume is mounted where it points; ZITADEL writes admin.pat there only on the ' +
          "instance's first start.",
      );
    }
    if (!pat) throw new Error(`Admin PAT file ${patFile} is empty`);

    const internalUrl = env['ZITADEL_INTERNAL_URL'] ?? 'http://zitadel-api:8080';
    const clientFor = (token: string): ZitadelClient =>
      new ZitadelClient({
        transport: createInternalHttpTransport(internalUrl, token, hostHeader),
        baseUrl: issuer,
      });
    const api = clientFor(pat);
    const whoAmIWithToken: WhoAmIWithToken = (token) => clientFor(token).whoAmI();
    const log = (line: string): void => console.log(line);
    const adminUsername = env['ZITADEL_ADMIN_USERNAME'] ?? DEFAULT_ADMIN_USERNAME;
    const result = await runProdBootstrap({
      api,
      files,
      store: PgProdStore.fromUrl(requiredEnv('DATABASE_MIGRATE_URL')),
      whoAmIWithToken,
      log,
      issuer,
      workspaceUrl,
      portalUrl,
      mcpPublicUrl,
      hostHeader,
      webhookUrl: env['ZITADEL_WEBHOOK_URL'] || PROD_WEBHOOK_URL,
      ...smtpSenderFromEnv(env),
      firstInstanceAdminUsername: adminUsername,
      ...(firstAdmin ? { firstAdmin } : {}),
      entity: {
        code: env['BOS_ENTITY_CODE'] || SEED_ENTITY.code,
        name: env['BOS_ENTITY_NAME'] || SEED_ENTITY.name,
        legalName: env['BOS_ENTITY_LEGAL_NAME'] || SEED_ENTITY.legalName,
      },
    });
    console.log(
      result.changes.length === 0 ? 'no changes' : `done: ${result.changes.length} change(s)`,
    );
    if (result.warnings.length > 0) {
      console.warn(`ATTENTION: ${result.warnings.length} manual step(s) needed:`);
      for (const line of result.warnings) console.warn(`  ! ${line}`);
    }
    if (argv.includes('--finalize')) {
      for (const line of await finalizeProdBootstrap({
        api,
        files,
        whoAmIWithToken,
        bootstrap: result,
        adminUsername,
        adminAlreadyRetired: argv.includes('--admin-already-retired'),
        apiRecreated: argv.includes('--api-recreated'),
        patFile,
        removeFile: (path) => rm(path, { force: true }),
        log,
      })) {
        console.log(`finalize: ${line}`);
      }
    }
  });
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    console.error(
      `bootstrap-prod failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
