// The API's only door into ZITADEL's management APIs, used with the `bos-provisioner` PAT.
// Serves the NFR "role assignment has one source of truth": ZITADEL grants are the truth and this
// client is how k-users reads and writes them (P1-PLAN §1).
//
// One method per ZITADEL call, so a wrong path or field found by the live probe is a one-line fix.
// Each method says which endpoint it uses and whether that shape is VERIFIED (the same call and body
// that P0's tools/seed-zitadel runs against a live v4.20.1 instance) or UNVERIFIED (from the docs
// or a guess; P1-PLAN §3 marks it [unverified]).
//
// Fails closed: without ZITADEL_PROVISIONER_TOKEN every call throws ZitadelNotConfiguredError.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';

import { ROLE_KEYS, type RoleKey, type UserStatusSchema } from '@bos/contracts';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { CoreConfig, isPrivateAddress } from '../config/config';
import { assertWithinOperationDeadline } from './operation-deadline';

/** Connect-protocol paths (`POST /zitadel.<pkg>.v2.<Service>/<Method>`), as in the seed. */
export const ZITADEL_ENDPOINTS = {
  // VERIFIED (seed findProject).
  listProjects: '/zitadel.project.v2.ProjectService/ListProjects',
  // UNVERIFIED: user v2 GetUserByID; body { userId }, response { user }.
  getUser: '/zitadel.user.v2.UserService/GetUserByID',
  // UNVERIFIED with this client's PAT: user v2 UpdateHumanUser (deprecated in v4 but served at v4.20.8), body
  // { userId, profile: { givenName, familyName, displayName } }. The proto requires both names (1 to 200 characters)
  // and caps displayName at 200; a profile that did not change is a no-op success, not an error.
  updateHumanUser: '/zitadel.user.v2.UserService/UpdateHumanUser',
  // PROD-U34, a person's own sign-in methods. VERIFIED at v4.20.8 with this client's PAT on the bos-u34 stack
  // (2026-12-04): ListAuthenticationFactors ({ userId } -> result[] of { state, otp | u2f{id,name} | otpSms | otpEmail },
  // READY only by default, passkeys not included), ListPasskeys ({ userId } -> result[] of { id, state, name }, `result`
  // left out when empty), SetPassword ({ userId, newPassword: { password, changeRequired }, currentPassword }; a wrong
  // current password is 400 COMMAND-3M0fs and counts toward the lockout), RegisterTOTP ({ userId } -> { uri, secret };
  // 409 already_exists while a READY app exists, a pending one is replaced), VerifyTOTPRegistration ({ userId, code })
  // and RemoveTOTP ({ userId }). UNVERIFIED on a live instance: RemoveU2F ({ userId, u2fId }) and RemovePasskey
  // ({ userId, passkeyId }); field names from user_service.proto, and the provisioner's IAM_ORG_MANAGER holds the
  // user.credential.write and user.passkey.write they check.
  listAuthenticationFactors: '/zitadel.user.v2.UserService/ListAuthenticationFactors',
  listPasskeys: '/zitadel.user.v2.UserService/ListPasskeys',
  setPassword: '/zitadel.user.v2.UserService/SetPassword',
  registerTotp: '/zitadel.user.v2.UserService/RegisterTOTP',
  verifyTotpRegistration: '/zitadel.user.v2.UserService/VerifyTOTPRegistration',
  removeTotp: '/zitadel.user.v2.UserService/RemoveTOTP',
  removeU2f: '/zitadel.user.v2.UserService/RemoveU2F',
  removePasskey: '/zitadel.user.v2.UserService/RemovePasskey',
  passwordReset: '/zitadel.user.v2.UserService/PasswordReset',
  // F1-Q5. VERIFIED at v4.20.1 (2026-11-20): each path exists and takes body { userId } (an unknown id answers
  // 404 "User could not be found", an unknown method answers "404 page not found"). UNVERIFIED: a real state change
  // with this client's PAT. ZITADEL refuses a change that does not fit (deactivating an invited user, reactivating
  // an active one) with a precondition error.
  deactivateUser: '/zitadel.user.v2.UserService/DeactivateUser',
  reactivateUser: '/zitadel.user.v2.UserService/ReactivateUser',
  lockUser: '/zitadel.user.v2.UserService/LockUser',
  unlockUser: '/zitadel.user.v2.UserService/UnlockUser',
  // VERIFIED path and organizationIdQuery (seed findUser). UNVERIFIED: the `query` paging object, the
  // `sortingColumn` value and the `details.totalResult` answer. reconcile does not trust any of them:
  // it aborts when the walk shows paging is not working (see UserMirror.reconcile).
  listUsers: '/zitadel.user.v2.UserService/ListUsers',
  // VERIFIED (seed createHumanUser), minus the password: an invited user sets their own.
  createUser: '/zitadel.user.v2.UserService/CreateUser',
  // UNVERIFIED with this client's PAT (seed AddSecret is verified with the seed's token): body { userId }, answer { clientSecret }.
  addSecret: '/zitadel.user.v2.UserService/AddSecret',
  // VERIFIED at v4.20.8 (2026-12-03, local instance): user v2 CreateInviteCode with body { userId, sendCode: { urlTemplate } }
  // mails the invite with that link.
  createInviteCode: '/zitadel.user.v2.UserService/CreateInviteCode',
  // UNVERIFIED with this client's PAT: user v2 ListAuthenticationMethodTypes, body { userId }, response
  // { authMethodTypes }. At v4.20.8 the list holds PASSWORD once a password is set, each passkey or second factor,
  // and IDP for each identity-provider link; a human who never accepted the invite has none.
  listAuthenticationMethodTypes: '/zitadel.user.v2.UserService/ListAuthenticationMethodTypes',
  // PROD-U36 (two-step reset). VERIFIED at v4.20.8 (2026-12-04, local instance, this client's PAT: the provisioner is
  // ORG_USER_MANAGER on the staff org and IAM_ORG_MANAGER on the instance). ListAuthenticationFactors body
  // { userId, states } answers { result: [{ state, otp | u2f { id, name } | otpSms | otpEmail }] }, leaving `result`
  // out when empty. RemoveTOTP { userId } answers 200, then 404 `not_found` once gone; RemoveU2F { userId, u2fId },
  // RemovePasskey { userId, passkeyId }, RemoveOTPSMS and RemoveOTPEmail { userId } answer 404 `not_found` for nothing
  // there. ListPasskeys { userId } -> { result: [{ id, state, name }] }. UNVERIFIED: removing a real U2F key or passkey.
  removeOtpSms: '/zitadel.user.v2.UserService/RemoveOTPSMS',
  removeOtpEmail: '/zitadel.user.v2.UserService/RemoveOTPEmail',
  // PROD-U36. VERIFIED at v4.20.8 (2026-12-04, as above): session v2 ListSessions { queries: [{ userIdQuery: { id } }] }
  // -> { sessions: [{ id, ... }] } lists the user's sessions; DeleteSession { sessionId } without the session token
  // answers 200, also for a session already deleted. A deleted session stays in the list for a few seconds. Removing a
  // factor does not end a session: each one is deleted. ListSessions takes query { offset, limit } (offset as a string):
  // offset 0 limit 1 answered the user's one session and offset 1 limit 1 answered none. UNVERIFIED: a real second page.
  listSessions: '/zitadel.session.v2.SessionService/ListSessions',
  deleteSession: '/zitadel.session.v2.SessionService/DeleteSession',
  // X-C06. UNVERIFIED with this client's PAT: session v2 GetSession { sessionId } -> { session: { id, factors } }
  // (public docs, session_service_v2). The PAT lists and deletes sessions (above), so reading one is expected to work.
  getSession: '/zitadel.session.v2.SessionService/GetSession',
  // UNVERIFIED with this client's PAT: user v2 DeleteUser, body { userId }. An unknown id answers 404.
  deleteUser: '/zitadel.user.v2.UserService/DeleteUser',
  // VERIFIED (seed findAuthorization / createAuthorization / updateAuthorization).
  listAuthorizations: '/zitadel.authorization.v2.AuthorizationService/ListAuthorizations',
  createAuthorization: '/zitadel.authorization.v2.AuthorizationService/CreateAuthorization',
  updateAuthorization: '/zitadel.authorization.v2.AuthorizationService/UpdateAuthorization',
  // UNVERIFIED: authorization v2 DeleteAuthorization; body { id }. Used when the role set becomes empty.
  deleteAuthorization: '/zitadel.authorization.v2.AuthorizationService/DeleteAuthorization',
  // K8 (portal access). VERIFIED path and body (seed findOrgByName / createOrg). UNVERIFIED with this
  // client's PAT: the seed makes bos-provisioner IAM_ORG_MANAGER on the instance for these calls
  // (tools/seed-zitadel PROVISIONER_IAM_ROLES), which no live run has confirmed yet.
  listOrganizations: '/zitadel.org.v2.OrganizationService/ListOrganizations',
  addOrganization: '/zitadel.org.v2.OrganizationService/AddOrganization',
  // VERIFIED path and body (seed createProjectGrant). UNVERIFIED: that a duplicate answers HTTP 409
  // (Connect maps already_exists to 409) and that the provisioner may grant the project.
  createProjectGrant: '/zitadel.project.v2.ProjectService/CreateProjectGrant',
  // VERIFIED path and body (seed listProjectGrants).
  listProjectGrants: '/zitadel.project.v2.ProjectService/ListProjectGrants',
  // VERIFIED path and body (seed updateProjectGrant).
  updateProjectGrant: '/zitadel.project.v2.ProjectService/UpdateProjectGrant',
  // VERIFIED path and bodies (seed ensureOrgLoginPolicyNoRegister, management v1 at v4.20.1): GET =
  // GetLoginPolicy, POST = AddCustomLoginPolicy, PUT = UpdateCustomLoginPolicy, on the org named by the
  // `x-zitadel-orgid` header. UNVERIFIED with this client's PAT (needs policy.write on the customer org).
  orgLoginPolicy: '/management/v1/policies/login',
  // F1-Q4. VERIFIED GET at v4.20.1 (2026-11-20, staff org): { policy: { details, isDefault }, isDefault } with
  // the attempt limits left out while they are 0 (no lockout). UNVERIFIED: POST = AddCustomLockoutPolicy and
  // PUT = UpdateCustomLockoutPolicy with body { maxPasswordAttempts, maxOtpAttempts }, and that the provisioner
  // holds policy.write on the staff org.
  orgLockoutPolicy: '/management/v1/policies/lockout',
} as const;

/** Where the login container serves Login V2 (infra/login/Dockerfile NEXT_PUBLIC_BASE_PATH). */
export const LOGIN_V2_BASE_PATH = '/ui/v2/login';
/**
 * The pages and query names the Login V2 app itself mails (ZITADEL v4.20.8 apps/login: verification-email.ts for the
 * invite, actions/password.ts for the reset). Built by concatenation: URL would percent-encode the {{.X}} placeholders.
 */
const LOGIN_V2_INVITE_PATH =
  '/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&invite=true';
const LOGIN_V2_PASSWORD_SET_PATH =
  '/password/set?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}';
/** ZITADEL v4.20.8 proto user.proto / password.proto: url_template max_len. */
const URL_TEMPLATE_MAX_LENGTH = 200;

/** The org lockout-policy settings a caller pins (management v1 field names). */
export interface OrgLockoutPolicy {
  maxPasswordAttempts: number;
  maxOtpAttempts: number;
}

/** The ZITADEL project that holds the role keys (tools/seed-zitadel/src/personas.ts PROJECT_NAME). */
export const BOS_PROJECT_NAME = 'business-os';

/** The first-factor times of one ZITADEL session, epoch seconds; null when the factor was never checked. */
export interface SessionFactors {
  userId: string | null;
  passwordAt: number | null;
  /** A passkey or security key check with user verification (a passkey sign-in). */
  passkeyAt: number | null;
  identityProviderAt: number | null;
}

export class ZitadelNotConfiguredError extends Error {
  constructor() {
    super('ZITADEL_PROVISIONER_TOKEN is not set: user sync and admin user calls are disabled');
    this.name = 'ZitadelNotConfiguredError';
  }
}

/** Any non-2xx answer. The message never carries the PAT or the request body. */
export class ZitadelHttpError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
    detail: string,
    /** ZITADEL's error code (`not_found`, ...), absent when the answer was not a ZITADEL error body. */
    readonly code?: string,
  ) {
    super(`ZITADEL ${path} answered ${status}: ${detail}`);
    this.name = 'ZitadelHttpError';
  }
}

/** Our status vocabulary (app.users.status) derived from ZITADEL's user state. */
export type MirroredStatus = z.infer<typeof UserStatusSchema>;

/** What k-users needs to know about one ZITADEL user. */
export interface ZitadelUser {
  id: string;
  /** The org that owns the user (`details.resourceOwner`). */
  orgId: string;
  email: string | null;
  displayName: string;
  /** Null when ZITADEL sent a state we do not recognise: callers leave the mirrored user unchanged. */
  status: MirroredStatus | null;
  /**
   * ZITADEL holds the user LOCKED (status 'inactive'): its lockout policy saw too many wrong passwords or codes, or
   * an admin locked them. Absent means false.
   */
  locked?: boolean;
  /** When ZITADEL last changed the user (`details.changeDate`), or null when it did not say. */
  changedAt?: Date | null;
  /** When ZITADEL created the user (`details.creationDate`), or null when it did not say. */
  createdAt: Date | null;
  /** A service (machine) user, not a person. Absent means a human. */
  machine?: boolean;
}

export interface ZitadelUserPage {
  users: ZitadelUser[];
  /** Offset of the next page, or null when this was the last one. */
  nextCursor: string | null;
  /** ZITADEL's own count of matching users (`details.totalResult`), or null when it sent none. */
  totalResult?: number | null;
}

/** The org login-policy settings a caller pins (management v1 field names). */
export interface OrgLoginPolicyPatch {
  allowRegister: boolean;
  forceMfa: boolean;
  forceMfaLocalOnly?: boolean;
  /** A protobuf duration such as `0s`. */
  mfaInitSkipLifetime?: string;
  /** `PASSWORDLESS_TYPE_ALLOWED` keeps passkeys and security keys available as an optional sign-in method. */
  passwordlessType?: 'PASSWORDLESS_TYPE_ALLOWED' | 'PASSWORDLESS_TYPE_NOT_ALLOWED';
  /**
   * Where Login V2 sends a user who signed in without an app's auth request (an invite or password-reset email
   * link opens the login app directly). Empty means a dead end on its /signedin page.
   */
  defaultRedirectUri?: string;
}

/**
 * A customer's or vendor's portal org (K8, K4): no self-registration, so nobody can sign themselves up into a
 * portal org, and no mandatory second factor (customers and vendors do not require MFA; staff orgs keep their
 * own MFA policy untouched). Passkeys stay allowed as an optional sign-in method, so passkey-only or
 * password-only both work and creating a passkey is optional. Pinned per org so a later change of the instance
 * policy cannot open the org. `defaultRedirectUri` is the portal root: Login V2 sends a sign-in that did not start
 * from the portal (an invite or reset email link) there, instead of to the instance default (the workspace). The
 * URL is the portal origin and path with exactly one trailing slash, the same form as the portal's post-logout
 * redirect (apps/portal oidc.ts), because ensureOrgLoginPolicy compares it byte for byte. tools/seed-zitadel keeps
 * a copy for the seeded orgs.
 */
export function portalLoginPolicy(portalPublicUrl: string): Readonly<OrgLoginPolicyPatch> {
  return {
    allowRegister: false,
    forceMfa: false,
    forceMfaLocalOnly: false,
    passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
    defaultRedirectUri: portalPublicUrl.replace(/\/+$/, '') + '/',
  };
}

/** A person's names as ZITADEL holds them. */
export interface HumanName {
  givenName: string;
  familyName: string;
  displayName: string;
}

/** A passkey or security key as ZITADEL lists it. */
export interface NamedKey {
  id: string;
  name: string;
}

/** The person's ready second factors. */
export interface SecondFactors {
  authenticatorApp: boolean;
  securityKeys: NamedKey[];
  /** One-time codes by email or SMS: still a second factor, though the product does not offer them. */
  otherOneTimeCodes: number;
}

/** What an org's login policy allows a person to sign in with (management v1 GetLoginPolicy). */
export interface SignInPolicy {
  /** A second step is required at sign-in: `forceMfa`, or `forceMfaLocalOnly` (staff sign in locally, by password). */
  forceMfa: boolean;
  /** `allowUsernamePassword`: a password is a way to sign in at all. */
  passwordAllowed: boolean;
  authenticatorAppAllowed: boolean;
  securityKeysAllowed: boolean;
  passkeysAllowed: boolean;
}

/** What resetSecondFactors removed: a factor that was already gone is not counted. */
export interface SecondFactorsRemoved {
  totp: boolean;
  u2f: number;
  otpSms: boolean;
  otpEmail: boolean;
  passkeys: number;
  /**
   * DeleteSession calls ZITADEL accepted. It answers 200 for a session already deleted, so a retry can count a session
   * again; a 404 `not_found` is taken as gone and not counted.
   */
  sessionsEnded: number;
}

/** resetSecondFactors stopped after it had removed something: what it removed, and why it stopped. */
export class SecondFactorsResetIncomplete extends Error {
  constructor(
    readonly removed: SecondFactorsRemoved,
    readonly failure: unknown,
  ) {
    super('The two-step reset stopped after removing some factors');
    this.name = 'SecondFactorsResetIncomplete';
  }
}

export interface CreateHumanInput {
  email: string;
  givenName: string;
  familyName: string;
}

const Str = z.string();

// UNVERIFIED field names: `state` and `details.resourceOwner` on a user v2 object.
const UserShape = z.object({
  userId: Str.min(1),
  state: Str.default('USER_STATE_UNSPECIFIED'),
  username: Str.default(''),
  preferredLoginName: Str.default(''),
  details: z
    .object({
      resourceOwner: Str.default(''),
      creationDate: Str.optional(),
      changeDate: Str.optional(),
    })
    .default({ resourceOwner: '' }),
  human: z
    .object({
      profile: z
        .object({
          displayName: Str.default(''),
          givenName: Str.default(''),
          familyName: Str.default(''),
        })
        .optional(),
      email: z.object({ email: Str.default('') }).optional(),
    })
    .optional(),
  machine: z.object({ name: Str.default('') }).optional(),
});
type UserShape = z.infer<typeof UserShape>;

const GetUserResponse = z.object({ user: UserShape });
// UNVERIFIED: `details.totalResult` (an int64, so ZITADEL sends it as a string).
const ListUsersResponse = z.object({
  result: z.array(UserShape).default([]),
  details: z.object({ totalResult: z.union([Str, z.number()]).optional() }).optional(),
});
const IdOnly = z.object({ id: Str.min(1) });
const OrgList = z.object({ result: z.array(z.object({ id: Str.min(1), name: Str })).default([]) });
const AddOrgResponse = z.object({ organizationId: Str.min(1) });
/** ZITADEL's exact-match method for user and org queries (the seed's EQ_QUERY). */
const EQ_QUERY = 'TEXT_QUERY_METHOD_EQUALS';
const ProjectList = z.object({
  projects: z.array(z.object({ projectId: Str.min(1), name: Str })).default([]),
});
const ProjectGrantList = z.object({
  projectGrants: z
    .array(
      z.object({
        grantedOrganizationId: Str,
        grantedRoleKeys: z.array(Str).default([]),
      }),
    )
    .default([]),
});
// VERIFIED: id and roles[].key (seed). UNVERIFIED: which field names the grant's org.
const AuthorizationList = z.object({
  authorizations: z
    .array(
      z.object({
        id: Str.min(1),
        roles: z.array(z.object({ key: Str })).default([]),
        organization: z.object({ id: Str }).optional(),
        organizationId: Str.optional(),
      }),
    )
    .optional(),
  // Either envelope may carry the count; the field is checked only to refuse an omitted list that should not be empty.
  details: z.object({ totalResult: z.union([Str, z.number()]).optional() }).optional(),
  pagination: z.object({ totalResult: z.union([Str, z.number()]).optional() }).optional(),
});
// Protobuf JSON omits false booleans and empty lists. Every other field is carried over (CARRY_OVER).
const LoginPolicyResponse = z.object({
  policy: z.looseObject({
    isDefault: z.boolean().default(false),
    allowRegister: z.boolean().default(false),
    forceMfa: z.boolean().default(false),
    forceMfaLocalOnly: z.boolean().default(false),
    secondFactors: z.array(Str).default([]),
    multiFactors: z.array(Str).default([]),
    idps: z.array(z.unknown()).default([]),
  }),
  isDefault: z.boolean().default(false),
});
// uint64 fields arrive as strings, and protobuf JSON leaves out zeros (0 = no lockout).
const Attempts = z.union([Str, z.number()]).optional();
const LockoutPolicyResponse = z.object({
  policy: z.looseObject({
    isDefault: z.boolean().default(false),
    maxPasswordAttempts: Attempts,
    maxOtpAttempts: Attempts,
  }),
  isDefault: z.boolean().default(false),
});
const attempts = (value: string | number | undefined): number => Number(value ?? 0);
/**
 * AddCustomLoginPolicy and UpdateCustomLoginPolicy replace the whole policy (proto3 scalars), so every
 * setting read must be sent back or it silently resets: allowUsernamePassword would become false and lock
 * everyone out. The same list as the seed's CARRY_OVER (tools/seed-zitadel/src/zitadel-client.ts).
 */
const CARRY_OVER = [
  'allowUsernamePassword',
  'allowExternalIdp',
  'forceMfa',
  'passwordlessType',
  'hidePasswordReset',
  'ignoreUnknownUsernames',
  'defaultRedirectUri',
  'passwordCheckLifetime',
  'externalLoginCheckLifetime',
  'mfaInitSkipLifetime',
  'secondFactorCheckLifetime',
  'multiFactorCheckLifetime',
  'allowDomainDiscovery',
  'disableLoginWithEmail',
  'disableLoginWithPhone',
  'forceMfaLocalOnly',
] as const;
const ErrorShape = z.object({ code: Str.optional(), message: Str.optional() });

const AuthMethodTypesResponse = z.object({ authMethodTypes: z.array(Str).default([]) });
const READY = 'AUTH_FACTOR_STATE_READY';
const FactorList = z.object({
  result: z
    .array(
      z.object({
        state: Str.default(''),
        otp: z.object({}).optional(),
        u2f: z.object({ id: Str.min(1), name: Str.default('') }).optional(),
        otpSms: z.object({}).optional(),
        otpEmail: z.object({}).optional(),
      }),
    )
    .default([]),
});
// Protobuf JSON leaves out an empty list and an empty message, so each factor kind shows as a present key.
const AuthFactorsResponse = z.object({
  result: z
    .array(
      z.object({
        otp: z.object({}).optional(),
        u2f: z.object({ id: Str.min(1) }).optional(),
        otpSms: z.object({}).optional(),
        otpEmail: z.object({}).optional(),
      }),
    )
    .default([]),
});
const PasskeyList = z.object({
  result: z
    .array(z.object({ id: Str.min(1), state: Str.default(''), name: Str.default('') }))
    .default([]),
});
// ZITADEL's JSON leaves out a false boolean, so every flag defaults to false.
const PolicyFactors = z.object({
  policy: z.object({
    allowUsernamePassword: z.boolean().default(false),
    forceMfa: z.boolean().default(false),
    forceMfaLocalOnly: z.boolean().default(false),
    secondFactors: z.array(Str).default([]),
    passwordlessType: Str.default(''),
  }),
});
const PasskeysResponse = z.object({ result: z.array(IdOnly).default([]) });
const SessionsResponse = z.object({ sessions: z.array(IdOnly).default([]) });
const FactorTime = z.object({ verifiedAt: Str.optional() });
const SessionResponse = z.object({
  session: z.object({
    id: Str.min(1),
    factors: z
      .object({
        user: z.object({ id: Str.default(''), verifiedAt: Str.optional() }).optional(),
        password: FactorTime.optional(),
        webAuthN: FactorTime.extend({ userVerified: z.boolean().default(false) }).optional(),
        intent: FactorTime.optional(),
      })
      .default({}),
  }),
});

function parse<S extends z.ZodType>(schema: S, data: unknown, what: string): z.infer<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new Error(`Unexpected ZITADEL response for ${what}: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}

function epochSeconds(timestamp: string | undefined): number | null {
  if (timestamp === undefined) return null;
  const ms = Date.parse(timestamp);
  if (Number.isNaN(ms)) return null;
  return Math.floor(ms / 1000);
}

/**
 * USER_STATE_INITIAL = created but never logged in (an open invite). Strict on purpose: only the
 * explicit INACTIVE and LOCKED states shut a user out. Anything else (UNSPECIFIED, DELETED, an empty
 * string, a state from a newer ZITADEL) is null = "unknown", and callers leave the user unchanged.
 * The old default of "not active means inactive" would lock everyone out if the field was renamed.
 */
export function statusFromState(state: string): MirroredStatus | null {
  switch (state) {
    case 'USER_STATE_ACTIVE':
      return 'active';
    case 'USER_STATE_INITIAL':
      return 'invited';
    case 'USER_STATE_INACTIVE':
    case 'USER_STATE_LOCKED':
      return 'inactive';
    default:
      return null;
  }
}

function dateOrNull(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function totalOrNull(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function toUser(u: UserShape): ZitadelUser {
  const profile = u.human?.profile;
  const email = u.human?.email?.email ?? '';
  const displayName =
    profile?.displayName ||
    [profile?.givenName, profile?.familyName].filter(Boolean).join(' ') ||
    u.machine?.name ||
    u.preferredLoginName ||
    u.username;
  return {
    id: u.userId,
    orgId: u.details.resourceOwner,
    email: email.length > 0 ? email : null,
    displayName,
    status: statusFromState(u.state),
    locked: u.state === 'USER_STATE_LOCKED',
    createdAt: dateOrNull(u.details.creationDate),
    changedAt: dateOrNull(u.details.changeDate),
    ...(u.machine ? { machine: true } : {}),
  };
}

const ROLE_KEY_SET: ReadonlySet<string> = new Set(ROLE_KEYS);

const PAGE_SIZE = 100;
/** The most ListSessions pages resetSecondFactors reads (5 000 sessions). */
const SESSION_PAGES_MAX = 50;
/** The most grant pages ensureProjectGrant reads looking for one org (100 000 orgs). */
const GRANT_PAGES_MAX = 1000;

@Injectable()
export class ZitadelAdminClient {
  private projectId: string | undefined;

  constructor(private readonly config: CoreConfig) {}

  /** The user, or null when ZITADEL says it does not exist (deleted). */
  async getUser(zitadelUserId: string): Promise<ZitadelUser | null> {
    try {
      const res = parse(
        GetUserResponse,
        await this.post(ZITADEL_ENDPOINTS.getUser, { userId: zitadelUserId }),
        'GetUserByID',
      );
      return toUser(res.user);
    } catch (error) {
      if (error instanceof ZitadelHttpError && error.status === 404) return null;
      throw error;
    }
  }

  /**
   * The login name the Login V2 pages take (`loginName`), or null when ZITADEL has no such user. Login V2 names its
   * keys from the browser (" Linux, Chrome Headless"): the lists below trim the names; no rename exists.
   */
  async preferredLoginName(zitadelUserId: string): Promise<string | null> {
    try {
      const res = parse(
        GetUserResponse,
        await this.post(ZITADEL_ENDPOINTS.getUser, { userId: zitadelUserId }),
        'GetUserByID',
      );
      return res.user.preferredLoginName || null;
    } catch (error) {
      if (error instanceof ZitadelHttpError && error.status === 404) return null;
      throw error;
    }
  }

  /** The person's names, or null when ZITADEL has no such user or it is not a human. */
  async getHumanName(zitadelUserId: string): Promise<HumanName | null> {
    try {
      const res = parse(
        GetUserResponse,
        await this.post(ZITADEL_ENDPOINTS.getUser, { userId: zitadelUserId }),
        'GetUserByID',
      );
      const profile = res.user.human?.profile;
      if (profile === undefined) return null;
      return {
        givenName: profile.givenName,
        familyName: profile.familyName,
        displayName: profile.displayName,
      };
    } catch (error) {
      if (error instanceof ZitadelHttpError && error.status === 404) return null;
      throw error;
    }
  }

  /** Changes the person's names and nothing else of the user. */
  async updateHumanName(zitadelUserId: string, name: HumanName): Promise<void> {
    await this.post(ZITADEL_ENDPOINTS.updateHumanUser, { userId: zitadelUserId, profile: name });
  }

  async listSecondFactors(zitadelUserId: string): Promise<SecondFactors> {
    const res = parse(
      FactorList,
      await this.post(ZITADEL_ENDPOINTS.listAuthenticationFactors, { userId: zitadelUserId }),
      'ListAuthenticationFactors',
    );
    const ready = res.result.filter((f) => f.state === READY);
    return {
      authenticatorApp: ready.some((f) => f.otp !== undefined),
      securityKeys: ready.flatMap((f) =>
        f.u2f ? [{ id: f.u2f.id, name: f.u2f.name.trim() }] : [],
      ),
      otherOneTimeCodes: ready.filter((f) => f.otpSms !== undefined || f.otpEmail !== undefined)
        .length,
    };
  }

  async listPasskeys(zitadelUserId: string): Promise<NamedKey[]> {
    const res = parse(
      PasskeyList,
      await this.post(ZITADEL_ENDPOINTS.listPasskeys, { userId: zitadelUserId }),
      'ListPasskeys',
    );
    return res.result
      .filter((p) => p.state === READY)
      .map(({ id, name }) => ({ id, name: name.trim() }));
  }

  async hasPassword(zitadelUserId: string): Promise<boolean> {
    const res = parse(
      AuthMethodTypesResponse,
      await this.post(ZITADEL_ENDPOINTS.listAuthenticationMethodTypes, { userId: zitadelUserId }),
      'ListAuthenticationMethodTypes',
    );
    return res.authMethodTypes.includes('AUTHENTICATION_METHOD_TYPE_PASSWORD');
  }

  async getSessionFactors(sessionId: string): Promise<SessionFactors> {
    const res = parse(
      SessionResponse,
      await this.post(ZITADEL_ENDPOINTS.getSession, { sessionId }),
      'GetSession',
    );
    const f = res.session.factors;
    return {
      userId: f.user?.id ? f.user.id : null,
      passwordAt: epochSeconds(f.password?.verifiedAt),
      passkeyAt: f.webAuthN?.userVerified ? epochSeconds(f.webAuthN.verifiedAt) : null,
      identityProviderAt: epochSeconds(f.intent?.verifiedAt),
    };
  }

  /** Ends one ZITADEL session. A 404 `not_found` counts as already ended. */
  async endSession(sessionId: string): Promise<void> {
    await this.remove(ZITADEL_ENDPOINTS.deleteSession, { sessionId });
  }

  /** The org's login policy (its own, or the instance's it inherits), read as the org. */
  async signInPolicy(zitadelOrgId: string): Promise<SignInPolicy> {
    const { policy } = parse(
      PolicyFactors,
      await this.request('GET', ZITADEL_ENDPOINTS.orgLoginPolicy, undefined, {
        'x-zitadel-orgid': zitadelOrgId,
      }),
      'GetLoginPolicy',
    );
    return {
      forceMfa: policy.forceMfa || policy.forceMfaLocalOnly,
      passwordAllowed: policy.allowUsernamePassword,
      authenticatorAppAllowed: policy.secondFactors.includes('SECOND_FACTOR_TYPE_OTP'),
      securityKeysAllowed: policy.secondFactors.includes('SECOND_FACTOR_TYPE_U2F'),
      passkeysAllowed: policy.passwordlessType === 'PASSWORDLESS_TYPE_ALLOWED',
    };
  }

  /** ZITADEL checks `currentPassword` (a wrong one counts toward the lockout) and the complexity policy. */
  async changePassword(
    zitadelUserId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    await this.post(ZITADEL_ENDPOINTS.setPassword, {
      userId: zitadelUserId,
      newPassword: { password: newPassword, changeRequired: false },
      currentPassword,
    });
  }

  /** Starts an authenticator app. The answer is a secret: never logged, and not echoed when it is malformed. */
  async registerTotp(zitadelUserId: string): Promise<{ uri: string; secret: string }> {
    const res = (await this.post(ZITADEL_ENDPOINTS.registerTotp, { userId: zitadelUserId })) as {
      uri?: unknown;
      secret?: unknown;
    };
    if (
      typeof res.uri !== 'string' ||
      res.uri === '' ||
      typeof res.secret !== 'string' ||
      res.secret === ''
    ) {
      throw new Error('Unexpected ZITADEL response for RegisterTOTP: no uri or secret');
    }
    return { uri: res.uri, secret: res.secret };
  }

  async verifyTotp(zitadelUserId: string, code: string): Promise<void> {
    await this.post(ZITADEL_ENDPOINTS.verifyTotpRegistration, { userId: zitadelUserId, code });
  }

  async removeTotp(zitadelUserId: string): Promise<void> {
    await this.post(ZITADEL_ENDPOINTS.removeTotp, { userId: zitadelUserId });
  }

  async removeSecurityKey(zitadelUserId: string, keyId: string): Promise<void> {
    await this.post(ZITADEL_ENDPOINTS.removeU2f, { userId: zitadelUserId, u2fId: keyId });
  }

  async removePasskey(zitadelUserId: string, passkeyId: string): Promise<void> {
    await this.post(ZITADEL_ENDPOINTS.removePasskey, { userId: zitadelUserId, passkeyId });
  }

  /**
   * Whether the user can sign in some way: a password, a passkey or second factor, or an identity-provider link.
   * False for an invited human who never accepted. ZITADEL's user state cannot tell: v2 CreateUser makes a user
   * USER_STATE_ACTIVE at once.
   */
  async hasSignInMethod(zitadelUserId: string): Promise<boolean> {
    return (await this.authenticationMethodTypes(zitadelUserId)).length > 0;
  }

  /** The user's sign-in method types (AUTHENTICATION_METHOD_TYPE_PASSWORD, _PASSKEY, _IDP, _TOTP, _U2F, ...). */
  async authenticationMethodTypes(zitadelUserId: string): Promise<string[]> {
    return parse(
      AuthMethodTypesResponse,
      await this.post(ZITADEL_ENDPOINTS.listAuthenticationMethodTypes, { userId: zitadelUserId }),
      'ListAuthenticationMethodTypes',
    ).authMethodTypes;
  }

  /**
   * Removes every second factor (TOTP, each U2F key, OTP by SMS and by email) and every passkey of the user, then ends
   * all their sessions, so they set up two-step sign-in again at their next sign-in. A remove that answers 404 found the
   * thing already gone, so a retry after a partial failure finishes the job. A failure after something was removed
   * throws SecondFactorsResetIncomplete, so the caller can record what is already gone.
   */
  async resetSecondFactors(userId: string): Promise<SecondFactorsRemoved> {
    const factors = parse(
      AuthFactorsResponse,
      await this.post(ZITADEL_ENDPOINTS.listAuthenticationFactors, {
        userId,
        states: ['AUTH_FACTOR_STATE_READY', 'AUTH_FACTOR_STATE_NOT_READY'],
      }),
      'ListAuthenticationFactors',
    ).result;
    const removed: SecondFactorsRemoved = {
      totp: false,
      u2f: 0,
      otpSms: false,
      otpEmail: false,
      passkeys: 0,
      sessionsEnded: 0,
    };
    try {
      return await this.removeFactorsAndSessions(userId, factors, removed);
    } catch (error) {
      const anyRemoved =
        removed.totp ||
        removed.u2f > 0 ||
        removed.otpSms ||
        removed.otpEmail ||
        removed.passkeys > 0 ||
        removed.sessionsEnded > 0;
      if (anyRemoved) throw new SecondFactorsResetIncomplete({ ...removed }, error);
      throw error;
    }
  }

  /** The removes and deletes of resetSecondFactors; counts into `removed` as it goes. */
  private async removeFactorsAndSessions(
    userId: string,
    factors: z.infer<typeof AuthFactorsResponse>['result'],
    removed: SecondFactorsRemoved,
  ): Promise<SecondFactorsRemoved> {
    for (const f of factors) {
      if (f.otp && (await this.remove(ZITADEL_ENDPOINTS.removeTotp, { userId }))) {
        removed.totp = true;
      }
      if (f.u2f && (await this.remove(ZITADEL_ENDPOINTS.removeU2f, { userId, u2fId: f.u2f.id }))) {
        removed.u2f += 1;
      }
      if (f.otpSms && (await this.remove(ZITADEL_ENDPOINTS.removeOtpSms, { userId }))) {
        removed.otpSms = true;
      }
      if (f.otpEmail && (await this.remove(ZITADEL_ENDPOINTS.removeOtpEmail, { userId }))) {
        removed.otpEmail = true;
      }
    }
    const passkeys = parse(
      PasskeysResponse,
      await this.post(ZITADEL_ENDPOINTS.listPasskeys, { userId }),
      'ListPasskeys',
    ).result;
    for (const p of passkeys) {
      if (await this.remove(ZITADEL_ENDPOINTS.removePasskey, { userId, passkeyId: p.id })) {
        removed.passkeys += 1;
      }
    }
    await this.endSessions(userId, removed);
    return removed;
  }

  /**
   * Deletes every session of the user. All pages are read first, so no delete shifts a page still to be read; a list
   * that lags still shows a session just deleted, so it is never re-read to confirm. Throws when the sessions fill
   * SESSION_PAGES_MAX pages. Counts each delete ZITADEL accepted into `removed.sessionsEnded` as it goes.
   */
  private async endSessions(userId: string, removed: SecondFactorsRemoved): Promise<void> {
    const ids = new Set<string>();
    for (let page = 0; ; page++) {
      if (page === SESSION_PAGES_MAX) {
        throw new Error(
          `ZITADEL lists more than ${SESSION_PAGES_MAX} pages of sessions for one user`,
        );
      }
      const sessions = parse(
        SessionsResponse,
        await this.post(ZITADEL_ENDPOINTS.listSessions, {
          query: { offset: String(page * PAGE_SIZE), limit: PAGE_SIZE },
          queries: [{ userIdQuery: { id: userId } }],
        }),
        'ListSessions',
      ).sessions;
      for (const s of sessions) ids.add(s.id);
      if (sessions.length < PAGE_SIZE) break;
    }
    for (const id of ids) {
      if (await this.remove(ZITADEL_ENDPOINTS.deleteSession, { sessionId: id })) {
        removed.sessionsEnded += 1;
      }
    }
  }

  /**
   * One remove or delete call; false when ZITADEL answers 404 `not_found` (already gone). A 404 without that code is
   * the router's answer for a path it does not serve, so it throws instead of passing for success.
   */
  private async remove(path: string, body: Record<string, string>): Promise<boolean> {
    assertWithinOperationDeadline();
    try {
      await this.post(path, body);
      return true;
    } catch (error) {
      if (error instanceof ZitadelHttpError && error.status === 404 && error.code === 'not_found') {
        return false;
      }
      throw error;
    }
  }

  /**
   * One page of the org's users, sorted by creation date ascending so offsets stay stable while
   * users are added (new users land at the end). The sort is sent explicitly: without it ZITADEL
   * orders by its own default and an offset walk can skip or repeat users. A short page (fewer rows
   * than asked) is the last one. Service (machine) users are listed too: the sync writes their rows hidden, and keeps
   * their roles, since one may approve (the QA seed's bos-loadtest-approver).
   */
  async listUsers(zitadelOrgId: string, cursor?: string | null): Promise<ZitadelUserPage> {
    const offset = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
    const res = parse(
      ListUsersResponse,
      await this.post(ZITADEL_ENDPOINTS.listUsers, {
        query: { offset: String(offset), limit: PAGE_SIZE, asc: true },
        sortingColumn: 'USER_FIELD_NAME_CREATION_DATE',
        queries: [{ organizationIdQuery: { organizationId: zitadelOrgId } }],
      }),
      'ListUsers',
    );
    const users = res.result.map(toUser);
    return {
      users,
      nextCursor: res.result.length === PAGE_SIZE ? String(offset + res.result.length) : null,
      totalResult: totalOrNull(res.details?.totalResult),
    };
  }

  /**
   * The user's role keys in our project, counted only for grants made in `zitadelOrgId` and only
   * when the key is one of ROLE_KEYS. A grant whose org cannot be read is dropped (fail closed).
   */
  async listGrants(zitadelUserId: string, zitadelOrgId: string): Promise<RoleKey[]> {
    const grants = await this.authorizations(zitadelUserId);
    const roles = new Set<RoleKey>();
    for (const grant of grants) {
      const grantOrg = grant.organization?.id ?? grant.organizationId;
      if (grantOrg !== zitadelOrgId) continue;
      for (const role of grant.roles) {
        if (ROLE_KEY_SET.has(role.key)) roles.add(role.key as RoleKey);
      }
    }
    return [...roles].sort();
  }

  /** Creates a human with an unverified email and no password; returns the ZITADEL user id. */
  async createHuman(zitadelOrgId: string, input: CreateHumanInput): Promise<string> {
    assertWithinOperationDeadline();
    const res = parse(
      IdOnly,
      await this.post(ZITADEL_ENDPOINTS.createUser, {
        organizationId: zitadelOrgId,
        username: input.email,
        human: {
          profile: {
            givenName: input.givenName,
            familyName: input.familyName,
            displayName: `${input.givenName} ${input.familyName}`,
          },
          email: { email: input.email, isVerified: false },
        },
      }),
      'CreateUser(human)',
    );
    return res.id;
  }

  /** Creates a service (machine) user with JWT access tokens; returns the ZITADEL user id. */
  async createMachineUser(zitadelOrgId: string, username: string, name: string): Promise<string> {
    assertWithinOperationDeadline();
    return parse(
      IdOnly,
      await this.post(ZITADEL_ENDPOINTS.createUser, {
        organizationId: zitadelOrgId,
        username,
        machine: {
          name,
          description: 'Business OS API client',
          accessTokenType: 'ACCESS_TOKEN_TYPE_JWT',
        },
      }),
      'CreateUser(machine)',
    ).id;
  }

  /** Generates the machine's client secret (shown once by ZITADEL). Never log the answer. */
  async addSecret(zitadelUserId: string): Promise<string> {
    assertWithinOperationDeadline();
    return parse(
      z.object({ clientSecret: z.string().min(1) }),
      await this.post(ZITADEL_ENDPOINTS.addSecret, { userId: zitadelUserId }),
      'AddSecret',
    ).clientSecret;
  }

  /** Replaces the user's role set in our project for `zitadelOrgId` (the whole set, not a delta). */
  async setGrants(
    zitadelUserId: string,
    zitadelOrgId: string,
    roles: readonly RoleKey[],
  ): Promise<void> {
    const existing = (await this.authorizations(zitadelUserId)).find(
      (a) => (a.organization?.id ?? a.organizationId) === zitadelOrgId,
    );
    const roleKeys = [...new Set(roles)].sort();
    // The project id is resolved first (it may need a request of its own), so the deadline check sits immediately before
    // the write.
    const projectId = !existing && roleKeys.length > 0 ? await this.bosProjectId() : null;
    if (existing || roleKeys.length > 0) assertWithinOperationDeadline();
    if (existing && roleKeys.length === 0) {
      await this.post(ZITADEL_ENDPOINTS.deleteAuthorization, { id: existing.id });
    } else if (existing) {
      await this.post(ZITADEL_ENDPOINTS.updateAuthorization, { id: existing.id, roleKeys });
    } else if (roleKeys.length > 0) {
      await this.post(ZITADEL_ENDPOINTS.createAuthorization, {
        userId: zitadelUserId,
        projectId,
        organizationId: zitadelOrgId,
        roleKeys,
      });
    }
  }

  /** The id of the org whose name is exactly `name`, or null. Org names are unique in a ZITADEL instance. */
  async findOrganizationByName(name: string): Promise<string | null> {
    const res = parse(
      OrgList,
      await this.post(ZITADEL_ENDPOINTS.listOrganizations, {
        queries: [{ nameQuery: { name, method: EQ_QUERY } }],
      }),
      'ListOrganizations(name)',
    );
    return res.result.find((o) => o.name === name)?.id ?? null;
  }

  /** Creates an org and returns its id. A taken name answers ZitadelHttpError 409. */
  async createOrganization(name: string): Promise<string> {
    return parse(
      AddOrgResponse,
      await this.post(ZITADEL_ENDPOINTS.addOrganization, { name }),
      'AddOrganization',
    ).organizationId;
  }

  /**
   * Grants our project to `zitadelOrgId` with `roles`, so users of that org can hold those roles (the seed
   * does the same for its customer and vendor orgs). An older customer grant may allow only customer_user:
   * widen it to both customer roles on a duplicate instead of assuming it already supports customer_admin.
   */
  async ensureProjectGrant(zitadelOrgId: string, roles: readonly RoleKey[]): Promise<void> {
    const grant = {
      projectId: await this.bosProjectId(),
      grantedOrganizationId: zitadelOrgId,
      roleKeys: [...new Set(roles)].sort(),
    };
    try {
      await this.post(ZITADEL_ENDPOINTS.createProjectGrant, grant);
    } catch (error) {
      if (!(error instanceof ZitadelHttpError && error.status === 409)) throw error;
      const existing = await this.findProjectGrant(grant.projectId, zitadelOrgId);
      // A duplicate alone does not prove what the grant contains. Refuse if it cannot be read.
      if (!existing) throw error;
      if (grant.roleKeys.every((role) => existing.grantedRoleKeys.includes(role))) return;
      // Widen only: never revoke roles already allowed for the org.
      await this.post(ZITADEL_ENDPOINTS.updateProjectGrant, {
        ...grant,
        roleKeys: [...new Set([...existing.grantedRoleKeys, ...grant.roleKeys])].sort(),
      });
    }
  }

  /**
   * The project's grant to `zitadelOrgId`, read a page at a time: every customer and vendor org holds a grant on the
   * one project, so the first page alone can miss this org. UNVERIFIED: the v2 `pagination` field (offset, limit,
   * asc). Should ZITADEL ignore it and answer the same page again, the walk stops at the first page that brings no
   * grant it has not seen, and it never reads more than GRANT_PAGES_MAX pages.
   */
  private async findProjectGrant(projectId: string, zitadelOrgId: string) {
    const seen = new Set<string>();
    for (let page = 0; page < GRANT_PAGES_MAX; page++) {
      const grants = parse(
        ProjectGrantList,
        await this.post(ZITADEL_ENDPOINTS.listProjectGrants, {
          pagination: { offset: String(page * PAGE_SIZE), limit: PAGE_SIZE, asc: true },
          filters: [{ inProjectIdsFilter: { ids: [projectId] } }],
        }),
        'ListProjectGrants',
      ).projectGrants;
      const found = grants.find((g) => g.grantedOrganizationId === zitadelOrgId);
      if (found) return found;
      const fresh = grants.filter((g) => !seen.has(g.grantedOrganizationId));
      if (grants.length < PAGE_SIZE || fresh.length === 0) return undefined;
      for (const g of fresh) seen.add(g.grantedOrganizationId);
    }
    return undefined;
  }

  /** The user of `zitadelOrgId` whose username is exactly `username`, or null. */
  async findHumanByUsername(zitadelOrgId: string, username: string): Promise<ZitadelUser | null> {
    const res = parse(
      ListUsersResponse,
      await this.post(ZITADEL_ENDPOINTS.listUsers, {
        queries: [
          { userNameQuery: { userName: username, method: EQ_QUERY } },
          { organizationIdQuery: { organizationId: zitadelOrgId } },
        ],
      }),
      'ListUsers(username)',
    );
    // Checked again here: a query field ZITADEL ignored must not hand back somebody else.
    const found = res.result.find(
      (u) => u.username === username && u.details.resourceOwner === zitadelOrgId,
    );
    return found ? toUser(found) : null;
  }

  /** The login policy every portal org gets, for this deployment's PORTAL_PUBLIC_URL. */
  portalLoginPolicy(): Readonly<OrgLoginPolicyPatch> {
    return portalLoginPolicy(this.config.PORTAL_PUBLIC_URL);
  }

  /**
   * Pins `patch` in the org's own login policy. An org that inherits the instance policy gets a custom one
   * (even when the inherited values already match, so a later instance change cannot open the org); a custom
   * policy that differs is updated; a matching custom policy is left alone. Every call names the org in
   * `x-zitadel-orgid`: without it management v1 acts on the provisioner's own org, the staff org.
   */
  async ensureOrgLoginPolicy(
    zitadelOrgId: string,
    patch: Readonly<OrgLoginPolicyPatch>,
  ): Promise<'created' | 'updated' | 'unchanged'> {
    const asOrg = { 'x-zitadel-orgid': zitadelOrgId };
    const current = parse(
      LoginPolicyResponse,
      await this.request('GET', ZITADEL_ENDPOINTS.orgLoginPolicy, undefined, asOrg),
      'GetLoginPolicy',
    );
    const { policy } = current;
    const inherited = policy.isDefault || current.isDefault;
    const matches = Object.entries(patch).every(([key, value]) => policy[key] === value);
    if (!inherited && matches) return 'unchanged';

    const body: Record<string, unknown> = {};
    for (const key of CARRY_OVER) if (policy[key] !== undefined) body[key] = policy[key];
    Object.assign(body, patch);

    if (inherited) {
      // The create request also takes the factor lists. IDP links come back without the owner type the
      // create request needs, so refuse rather than drop them silently (fail closed: no user is made).
      if (policy.idps.length > 0) {
        throw new Error(
          `The login policy inherited by ZITADEL org ${zitadelOrgId} has identity provider links; ` +
            'copy them by hand into a custom org policy',
        );
      }
      try {
        await this.request(
          'POST',
          ZITADEL_ENDPOINTS.orgLoginPolicy,
          { ...body, secondFactors: policy.secondFactors, multiFactors: policy.multiFactors },
          asOrg,
        );
        return 'created';
      } catch (error) {
        // A concurrent grant created the custom policy a moment ago: update that one instead.
        if (!(error instanceof ZitadelHttpError && error.status === 409)) throw error;
      }
    }
    // Update has no factor or IDP lists: those have their own endpoints and stay as they are.
    await this.request('PUT', ZITADEL_ENDPOINTS.orgLoginPolicy, body, asOrg);
    return 'updated';
  }

  /** Asks ZITADEL to mail the invite link (the user then sets a password and enrols TOTP). */
  async sendInviteCode(zitadelUserId: string): Promise<void> {
    assertWithinOperationDeadline();
    await this.post(ZITADEL_ENDPOINTS.createInviteCode, {
      userId: zitadelUserId,
      sendCode: {
        // ZITADEL substitutes "ZITADEL" for {{.ApplicationName}} when this is left out.
        applicationName: 'Business OS',
        ...this.loginV2Link(LOGIN_V2_INVITE_PATH),
      },
    });
  }

  /** Shuts the user out of every sign-in (state INACTIVE) until reactivated. */
  async deactivateUser(zitadelUserId: string): Promise<void> {
    assertWithinOperationDeadline();
    await this.post(ZITADEL_ENDPOINTS.deactivateUser, { userId: zitadelUserId });
  }

  /** Lets a deactivated user sign in again (state ACTIVE). */
  async reactivateUser(zitadelUserId: string): Promise<void> {
    assertWithinOperationDeadline();
    await this.post(ZITADEL_ENDPOINTS.reactivateUser, { userId: zitadelUserId });
  }

  /** Deletes the user (cancels an invite). A 404 means it is already gone, which is the outcome wanted. */
  async deleteUser(zitadelUserId: string): Promise<void> {
    assertWithinOperationDeadline();
    try {
      await this.post(ZITADEL_ENDPOINTS.deleteUser, { userId: zitadelUserId });
    } catch (error) {
      if (error instanceof ZitadelHttpError && error.status === 404) return;
      throw error;
    }
  }

  /** Shuts the user out of every sign-in (state LOCKED) until unlocked. */
  async lockUser(zitadelUserId: string): Promise<void> {
    assertWithinOperationDeadline();
    await this.post(ZITADEL_ENDPOINTS.lockUser, { userId: zitadelUserId });
  }

  /** Lets a locked user sign in again (state ACTIVE) and resets their failed attempts. */
  async unlockUser(zitadelUserId: string): Promise<void> {
    assertWithinOperationDeadline();
    await this.post(ZITADEL_ENDPOINTS.unlockUser, { userId: zitadelUserId });
  }

  /**
   * Pins the attempt limits in the org's own lockout policy (F1-Q4), the same way ensureOrgLoginPolicy pins the login
   * policy: an org that inherits the instance policy gets a custom one, a custom one that differs is updated, and a
   * matching custom one is left alone. The org is named in `x-zitadel-orgid`.
   */
  async ensureOrgLockoutPolicy(
    zitadelOrgId: string,
    want: Readonly<OrgLockoutPolicy>,
  ): Promise<'created' | 'updated' | 'unchanged'> {
    const asOrg = { 'x-zitadel-orgid': zitadelOrgId };
    const current = parse(
      LockoutPolicyResponse,
      await this.request('GET', ZITADEL_ENDPOINTS.orgLockoutPolicy, undefined, asOrg),
      'GetLockoutPolicy',
    );
    const { policy } = current;
    const inherited = policy.isDefault || current.isDefault;
    const matches =
      attempts(policy.maxPasswordAttempts) === want.maxPasswordAttempts &&
      attempts(policy.maxOtpAttempts) === want.maxOtpAttempts;
    if (!inherited && matches) return 'unchanged';
    const body = { ...policy, ...want };
    delete (body as Record<string, unknown>).details;
    delete (body as Record<string, unknown>).isDefault;
    if (inherited) {
      try {
        await this.request('POST', ZITADEL_ENDPOINTS.orgLockoutPolicy, body, asOrg);
        return 'created';
      } catch (error) {
        // Another process created the custom policy a moment ago: update that one instead.
        if (!(error instanceof ZitadelHttpError && error.status === 409)) throw error;
      }
    }
    await this.request('PUT', ZITADEL_ENDPOINTS.orgLockoutPolicy, body, asOrg);
    return 'updated';
  }

  async sendPasswordReset(zitadelUserId: string): Promise<void> {
    await this.post(ZITADEL_ENDPOINTS.passwordReset, {
      userId: zitadelUserId,
      sendLink: {
        notificationType: 'NOTIFICATION_TYPE_Email',
        ...this.loginV2Link(LOGIN_V2_PASSWORD_SET_PATH),
      },
    });
  }

  /**
   * A mail link template on the public auth host's Login V2. ZITADEL's own fallback is the v1 /ui/login page for an
   * invite whatever the instance's loginV2 feature says (v4.20.8 user_notifier.go inviteCodeTemplate), and for a reset
   * whenever the feature is not required; the production auth host answers /ui/login with 404. A template over
   * ZITADEL's 200-character limit (a very long auth hostname) is left out, as before, rather than failing the request.
   */
  private loginV2Link(pathAndQuery: string): { urlTemplate?: string } {
    const hostHeader = this.config.ZITADEL_HOST_HEADER;
    const origin =
      hostHeader === undefined
        ? new URL(this.config.ZITADEL_API_URL).origin
        : `https://${hostHeader}`;
    const urlTemplate = `${origin}${LOGIN_V2_BASE_PATH}${pathAndQuery}`;
    return urlTemplate.length <= URL_TEMPLATE_MAX_LENGTH ? { urlTemplate } : {};
  }

  private async authorizations(zitadelUserId: string) {
    const res = parse(
      AuthorizationList,
      await this.post(ZITADEL_ENDPOINTS.listAuthorizations, {
        filters: [
          { inUserIds: { ids: [zitadelUserId] } },
          { projectId: { id: await this.bosProjectId() } },
        ],
      }),
      'ListAuthorizations',
    );
    // Protobuf JSON omits an empty list, but a positive count with no list is a broken answer, not "no roles": reading
    // it as none would strip every role of the person (fail closed means an error here, not an empty set).
    const total = totalOrNull(res.pagination?.totalResult ?? res.details?.totalResult);
    if (res.authorizations === undefined && total !== null && total > 0) {
      throw new Error('ListAuthorizations answered a positive count without the authorizations');
    }
    return res.authorizations ?? [];
  }

  /** Found by name once per process; the project id never changes after the seed created it. */
  private async bosProjectId(): Promise<string> {
    if (this.projectId) return this.projectId;
    const res = parse(
      ProjectList,
      await this.post(ZITADEL_ENDPOINTS.listProjects, {
        filters: [
          {
            projectNameFilter: {
              projectName: BOS_PROJECT_NAME,
              method: 'TEXT_FILTER_METHOD_EQUALS',
            },
          },
        ],
      }),
      'ListProjects',
    );
    const project = res.projects.find((p) => p.name === BOS_PROJECT_NAME);
    if (!project) throw new Error(`ZITADEL project "${BOS_PROJECT_NAME}" not found; run the seed`);
    this.projectId = project.projectId;
    return project.projectId;
  }

  private post(path: string, body: unknown): Promise<unknown> {
    return this.request('POST', path, body);
  }

  private async request(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<unknown> {
    const token = this.config.ZITADEL_PROVISIONER_TOKEN;
    if (!token) throw new ZitadelNotConfiguredError();
    const base = this.config.ZITADEL_API_URL.replace(/\/+$/, '');
    const hostHeader = this.config.ZITADEL_HOST_HEADER;
    if (hostHeader !== undefined) {
      const answer = await sendWithHostHeader(base, path, method, hostHeader, {
        headers: {
          ...headers,
          'content-type': 'application/json',
          'connect-protocol-version': '1',
          authorization: `Bearer ${token}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return readAnswer(path, answer.status, answer.text);
    }
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...headers,
        'content-type': 'application/json',
        'connect-protocol-version': '1',
        authorization: `Bearer ${token}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // A hung ZITADEL must not hold a worker slot or an admin request forever.
      signal: AbortSignal.timeout(10_000),
    });
    let text: string;
    try {
      text = await res.text();
    } catch (error) {
      // The status arrived: a refusal stays a refusal (the sign-in check reads a TypeError as unreachable, X-C06).
      if (res.status < 200 || res.status > 299) {
        throw new ZitadelHttpError(path, res.status, 'the answer body could not be read');
      }
      throw error;
    }
    return readAnswer(path, res.status, text);
  }
}

/** A hung ZITADEL must not hold a worker slot or an admin request forever. */
const REQUEST_TIMEOUT_MS = 10_000;
/** The most bytes read from one answer on the internal route; the largest real answer (a 100-user page) is far less. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

/** The parsed JSON of a 2xx answer, or ZitadelHttpError with ZITADEL's code and message (or the first 200 chars). */
function readAnswer(path: string, status: number, text: string): unknown {
  if (status < 200 || status > 299) {
    let detail = text.slice(0, 200);
    let code: string | undefined;
    try {
      const parsed = ErrorShape.safeParse(JSON.parse(text));
      if (parsed.success) {
        detail = `${parsed.data.code ?? ''} ${parsed.data.message ?? ''}`.trim();
        code = parsed.data.code;
      }
    } catch {
      // Not JSON (a proxy error page): keep the truncated text.
    }
    throw new ZitadelHttpError(path, status, detail, code);
  }
  return text.length > 0 ? (JSON.parse(text) as unknown) : {};
}

/**
 * The socket's name lookup on the plain-http internal route. It resolves every address of the name and refuses the
 * connection unless all of them are private or loopback (the same rule config applies to an IP literal), so a DNS
 * search suffix cannot send the PAT to the internet. The socket then connects to an address checked here. Node skips
 * the lookup for an IP literal, which config has already checked.
 */
const privateOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    const list = addresses;
    if (list.length === 0 || !list.every((a) => isPrivateAddress(a.address))) {
      return callback(
        new Error(
          `${hostname} resolved to a public address; refusing to send the token in plain http`,
        ),
        '',
        0,
      );
    }
    if (options.all) return (callback as unknown as AllLookupCallback)(null, list);
    const [first] = list as [LookupAddress];
    return callback(null, first.address, first.family);
  });
};
type AllLookupCallback = (error: Error | null, addresses: LookupAddress[]) => void;

/**
 * One call on ZITADEL's internal address while presenting the public host: `Host` picks the instance and
 * `X-Forwarded-Proto: https` makes ZITADEL build https URLs. Built on node:http, not fetch: fetch (undici) drops a
 * caller's `Host` header and sends the URL's host instead (same as tools/seed-zitadel createInternalHttpTransport).
 */
function sendWithHostHeader(
  base: string,
  path: string,
  method: string,
  hostHeader: string,
  init: { headers: Record<string, string>; body?: string },
): Promise<{ status: number; text: string }> {
  const url = new URL(`${base}${path}`);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    /** The answer's status once its headers arrived: a refusal stays a refusal if its body then fails (X-C06). */
    let refusedWith: number | undefined;
    const failBody = (error: Error): void =>
      fail(
        refusedWith === undefined
          ? error
          : new ZitadelHttpError(path, refusedWith, 'the answer body could not be read'),
      );
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      reject(error);
    };
    const req = send(
      url,
      {
        method,
        // Plain http carries the PAT in clear, so the name must resolve to private or loopback addresses only.
        ...(url.protocol === 'http:' ? { lookup: privateOnlyLookup } : {}),
        headers: {
          ...init.headers,
          host: hostHeader,
          'x-forwarded-proto': 'https',
          ...(init.body === undefined ? {} : { 'content-length': Buffer.byteLength(init.body) }),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status > 299) refusedWith = status;
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          // A broken or hostile upstream must not fill the process memory: stop reading and hang up.
          if (size > MAX_ANSWER_BYTES) {
            fail(new Error(`ZITADEL ${path} answer exceeded 4 MiB at ${url.origin}`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', (error) => failBody(unreachable(path, url, error)));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    // One deadline for the whole call, body included. The messages name the address, never the PAT or the body.
    const timer = setTimeout(
      () =>
        failBody(
          new Error(
            `ZITADEL ${path} timed out after ${REQUEST_TIMEOUT_MS / 1000} s at ${url.origin}`,
          ),
        ),
      REQUEST_TIMEOUT_MS,
    );
    // Node may report a broken socket here even after the headers arrived: the same rule as a body error.
    req.on('error', (error) => failBody(unreachable(path, url, error)));
    req.end(init.body);
  });
}

function unreachable(path: string, url: URL, error: Error): Error {
  return new Error(`ZITADEL ${path} unreachable at ${url.origin}: ${error.message}`);
}
