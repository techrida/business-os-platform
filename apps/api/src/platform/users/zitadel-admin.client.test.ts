// Unit tests of the ZITADEL admin client calls K8 (portal access) added: the path and body of each request,
// and how "already exists" answers turn into a lookup instead of an error. fetch is stubbed; no ZITADEL runs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoreConfig } from '../config/config';
import { runOutsideOperationDeadline, runWithOperationDeadline } from './operation-deadline';
import {
  type OrgLoginPolicyPatch,
  ZITADEL_ENDPOINTS,
  ZitadelAdminClient,
  SecondFactorsResetIncomplete,
  ZitadelHttpError,
} from './zitadel-admin.client';

interface Call {
  path: string;
  body: Record<string, unknown>;
}

let calls: Call[];
/** The HTTP method and `x-zitadel-orgid` header of each request, in the same order as `calls`. */
let sent: Array<{ method: string; orgId: string | undefined }>;
let answers: Array<{ status: number; body: unknown }>;

function client(): ZitadelAdminClient {
  return new ZitadelAdminClient({
    ZITADEL_API_URL: 'http://zitadel.test/',
    ZITADEL_PROVISIONER_TOKEN: 'pat',
  } as CoreConfig);
}

beforeEach(() => {
  calls = [];
  sent = [];
  answers = [];
  vi.stubGlobal(
    'fetch',
    (url: string, init: { method: string; body?: string; headers: Record<string, string> }) => {
      calls.push({
        path: url.replace('http://zitadel.test', ''),
        body: init.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>),
      });
      sent.push({ method: init.method, orgId: init.headers['x-zitadel-orgid'] });
      const next = answers.shift() ?? { status: 200, body: {} };
      return Promise.resolve(
        new Response(JSON.stringify(next.body), {
          status: next.status,
          headers: { 'content-type': 'application/json' },
        }),
      );
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('organizations', () => {
  it('finds an org by its exact name (the seed findOrgByName query)', async () => {
    answers.push({
      status: 200,
      body: {
        result: [
          { id: 'o-other', name: 'Acme [p-1] extra' },
          { id: 'o-1', name: 'Acme [p-1]' },
        ],
      },
    });
    await expect(client().findOrganizationByName('Acme [p-1]')).resolves.toBe('o-1');
    expect(calls).toEqual([
      {
        path: ZITADEL_ENDPOINTS.listOrganizations,
        body: {
          queries: [{ nameQuery: { name: 'Acme [p-1]', method: 'TEXT_QUERY_METHOD_EQUALS' } }],
        },
      },
    ]);
  });

  it('answers null when no org has the name', async () => {
    answers.push({ status: 200, body: { result: [] } });
    await expect(client().findOrganizationByName('nobody')).resolves.toBeNull();
  });

  it('creates an org and returns its id (the seed createOrg body)', async () => {
    answers.push({ status: 200, body: { organizationId: 'o-new' } });
    await expect(client().createOrganization('Acme [p-1]')).resolves.toBe('o-new');
    expect(calls).toEqual([
      { path: ZITADEL_ENDPOINTS.addOrganization, body: { name: 'Acme [p-1]' } },
    ]);
  });
});

describe('ensureProjectGrant', () => {
  it('grants the project to the org with the given role keys', async () => {
    answers.push(
      { status: 200, body: { projects: [{ projectId: 'proj-1', name: 'business-os' }] } },
      { status: 200, body: {} },
    );
    await client().ensureProjectGrant('o-1', ['customer_user']);
    expect(calls[1]).toEqual({
      path: ZITADEL_ENDPOINTS.createProjectGrant,
      body: { projectId: 'proj-1', grantedOrganizationId: 'o-1', roleKeys: ['customer_user'] },
    });
  });

  it('leaves an existing grant alone when all requested roles are present', async () => {
    answers.push(
      { status: 200, body: { projects: [{ projectId: 'proj-1', name: 'business-os' }] } },
      { status: 409, body: { code: 'already_exists', message: 'Project grant already exists' } },
      {
        status: 200,
        body: {
          projectGrants: [
            { grantedOrganizationId: 'o-other', grantedRoleKeys: ['customer_user'] },
            { grantedOrganizationId: 'o-1', grantedRoleKeys: ['customer_admin', 'customer_user'] },
          ],
        },
      },
    );
    await expect(
      client().ensureProjectGrant('o-1', ['customer_user', 'customer_admin']),
    ).resolves.toBeUndefined();
    expect(calls).toHaveLength(3);
    expect(calls[2]).toEqual({
      path: ZITADEL_ENDPOINTS.listProjectGrants,
      body: {
        pagination: { offset: '0', limit: 100, asc: true },
        filters: [{ inProjectIdsFilter: { ids: ['proj-1'] } }],
      },
    });
  });

  const fullPage = (from: number) =>
    Array.from({ length: 100 }, (_, i) => ({
      grantedOrganizationId: `o-other-${from + i}`,
      grantedRoleKeys: ['vendor_user'],
    }));

  it('finds the org grant on a later page of a long grant list', async () => {
    answers.push(
      { status: 200, body: { projects: [{ projectId: 'proj-1', name: 'business-os' }] } },
      { status: 409, body: { code: 'already_exists', message: 'Project grant already exists' } },
      { status: 200, body: { projectGrants: fullPage(0) } },
      {
        status: 200,
        body: {
          projectGrants: [
            { grantedOrganizationId: 'o-1', grantedRoleKeys: ['customer_admin', 'customer_user'] },
          ],
        },
      },
    );
    await expect(
      client().ensureProjectGrant('o-1', ['customer_user', 'customer_admin']),
    ).resolves.toBeUndefined();
    expect(calls).toHaveLength(4);
    expect(calls[3]).toMatchObject({
      path: ZITADEL_ENDPOINTS.listProjectGrants,
      body: { pagination: { offset: '100', limit: 100 } },
    });
  });

  it('stops when the server answers the same page again and rethrows the duplicate', async () => {
    answers.push(
      { status: 200, body: { projects: [{ projectId: 'proj-1', name: 'business-os' }] } },
      { status: 409, body: { code: 'already_exists', message: 'Project grant already exists' } },
      { status: 200, body: { projectGrants: fullPage(0) } },
      { status: 200, body: { projectGrants: fullPage(0) } },
    );
    await expect(client().ensureProjectGrant('o-1', ['customer_user'])).rejects.toBeInstanceOf(
      ZitadelHttpError,
    );
    expect(calls).toHaveLength(4);
  });

  it('widens an already-existing customer project grant to both portal roles', async () => {
    answers.push(
      { status: 200, body: { projects: [{ projectId: 'proj-1', name: 'business-os' }] } },
      { status: 409, body: { code: 'already_exists', message: 'Project grant already exists' } },
      {
        status: 200,
        body: {
          projectGrants: [
            { grantedOrganizationId: 'o-1', grantedRoleKeys: ['customer_user', 'existing_role'] },
          ],
        },
      },
      { status: 200, body: {} },
    );
    await client().ensureProjectGrant('o-1', ['customer_user', 'customer_admin']);
    expect(calls.at(-1)).toEqual({
      path: ZITADEL_ENDPOINTS.updateProjectGrant,
      body: {
        projectId: 'proj-1',
        grantedOrganizationId: 'o-1',
        roleKeys: ['customer_admin', 'customer_user', 'existing_role'],
      },
    });
  });

  it('still throws any other error', async () => {
    answers.push(
      { status: 200, body: { projects: [{ projectId: 'proj-1', name: 'business-os' }] } },
      { status: 403, body: { code: 'permission_denied', message: 'No' } },
    );
    await expect(client().ensureProjectGrant('o-1', ['customer_user'])).rejects.toBeInstanceOf(
      ZitadelHttpError,
    );
  });
});

describe('listUsers', () => {
  it('lists every user of one org, service users too: one may approve, so its roles must be mirrored (PROD-U29)', async () => {
    answers.push({ status: 200, body: { result: [], details: { totalResult: '0' } } });

    await client().listUsers('o-1');

    expect(calls).toEqual([
      {
        path: ZITADEL_ENDPOINTS.listUsers,
        body: {
          query: { offset: '0', limit: 100, asc: true },
          sortingColumn: 'USER_FIELD_NAME_CREATION_DATE',
          queries: [{ organizationIdQuery: { organizationId: 'o-1' } }],
        },
      },
    ]);
  });
});

describe('findHumanByUsername', () => {
  it('looks the user up by exact username inside one org (the seed findUser query)', async () => {
    answers.push({
      status: 200,
      body: {
        result: [
          {
            userId: 'u-1',
            state: 'USER_STATE_INITIAL',
            username: 'ana@acme.test',
            details: { resourceOwner: 'o-1' },
            human: { email: { email: 'ana@acme.test' }, profile: { displayName: 'Ana B' } },
          },
        ],
      },
    });
    const user = await client().findHumanByUsername('o-1', 'ana@acme.test');
    expect(user).toMatchObject({ id: 'u-1', orgId: 'o-1', status: 'invited' });
    expect(calls).toEqual([
      {
        path: ZITADEL_ENDPOINTS.listUsers,
        body: {
          queries: [
            { userNameQuery: { userName: 'ana@acme.test', method: 'TEXT_QUERY_METHOD_EQUALS' } },
            { organizationIdQuery: { organizationId: 'o-1' } },
          ],
        },
      },
    ]);
  });

  it('ignores a row from another org or with another username', async () => {
    answers.push({
      status: 200,
      body: {
        result: [
          { userId: 'u-2', username: 'ana@acme.test', details: { resourceOwner: 'o-2' } },
          { userId: 'u-3', username: 'bob@acme.test', details: { resourceOwner: 'o-1' } },
        ],
      },
    });
    await expect(client().findHumanByUsername('o-1', 'ana@acme.test')).resolves.toBeNull();
  });
});

describe('ensureOrgLoginPolicy', () => {
  /** Registration off and MFA forced: the compare-and-write rules, without the portal redirect. */
  const REGISTRATION_AND_MFA: Readonly<OrgLoginPolicyPatch> = {
    allowRegister: false,
    forceMfa: true,
    forceMfaLocalOnly: false,
    mfaInitSkipLifetime: '0s',
  };
  // What GetLoginPolicy answers for an org that inherits the instance policy (protobuf JSON omits false).
  const inherited = {
    policy: {
      isDefault: true,
      allowUsernamePassword: true,
      allowRegister: true,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      passwordCheckLifetime: '864000s',
      secondFactors: ['SECOND_FACTOR_TYPE_OTP'],
      multiFactors: ['MULTI_FACTOR_TYPE_U2F_WITH_VERIFICATION'],
    },
  };
  /** The org's own policy is a full replacement, so every setting read must be sent back. */
  const carried = {
    allowUsernamePassword: true,
    passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
    passwordCheckLifetime: '864000s',
  };

  it('pins self-registration off and MFA on in a new custom policy when the org inherits the instance one', async () => {
    answers.push({ status: 200, body: inherited }, { status: 200, body: {} });
    await expect(client().ensureOrgLoginPolicy('o-1', REGISTRATION_AND_MFA)).resolves.toBe(
      'created',
    );
    expect(calls).toEqual([
      { path: ZITADEL_ENDPOINTS.orgLoginPolicy, body: {} },
      {
        path: ZITADEL_ENDPOINTS.orgLoginPolicy,
        body: {
          ...carried,
          allowRegister: false,
          forceMfa: true,
          forceMfaLocalOnly: false,
          mfaInitSkipLifetime: '0s',
          secondFactors: ['SECOND_FACTOR_TYPE_OTP'],
          multiFactors: ['MULTI_FACTOR_TYPE_U2F_WITH_VERIFICATION'],
        },
      },
    ]);
    // Every call names the customer org: without the header management v1 would change the staff org.
    expect(sent).toEqual([
      { method: 'GET', orgId: 'o-1' },
      { method: 'POST', orgId: 'o-1' },
    ]);
  });

  it('updates an existing custom policy that still allows self-registration or skips MFA', async () => {
    answers.push(
      {
        status: 200,
        body: { policy: { ...inherited.policy, isDefault: false, allowRegister: false } },
      },
      { status: 200, body: {} },
    );
    await expect(client().ensureOrgLoginPolicy('o-1', REGISTRATION_AND_MFA)).resolves.toBe(
      'updated',
    );
    expect(calls[1]).toEqual({
      path: ZITADEL_ENDPOINTS.orgLoginPolicy,
      body: {
        ...carried,
        allowRegister: false,
        forceMfa: true,
        forceMfaLocalOnly: false,
        mfaInitSkipLifetime: '0s',
      },
    });
    expect(sent).toEqual([
      { method: 'GET', orgId: 'o-1' },
      { method: 'PUT', orgId: 'o-1' },
    ]);
  });

  it('writes nothing when the custom policy already matches', async () => {
    answers.push({
      status: 200,
      body: {
        policy: {
          ...carried,
          isDefault: false,
          forceMfa: true,
          mfaInitSkipLifetime: '0s',
        },
      },
    });
    await expect(client().ensureOrgLoginPolicy('o-1', REGISTRATION_AND_MFA)).resolves.toBe(
      'unchanged',
    );
    expect(sent).toEqual([{ method: 'GET', orgId: 'o-1' }]);
  });

  it('still pins an inherited policy that happens to match, so a later instance change cannot open the org', async () => {
    answers.push(
      {
        status: 200,
        body: { policy: { isDefault: true, forceMfa: true, mfaInitSkipLifetime: '0s' } },
      },
      { status: 200, body: {} },
    );
    await expect(client().ensureOrgLoginPolicy('o-1', REGISTRATION_AND_MFA)).resolves.toBe(
      'created',
    );
    expect(sent.map((s) => s.method)).toEqual(['GET', 'POST']);
  });

  it('falls back to an update when a concurrent grant created the custom policy first', async () => {
    answers.push(
      { status: 200, body: inherited },
      { status: 409, body: { code: 'already_exists', message: 'Policy already exists' } },
      { status: 200, body: {} },
    );
    await expect(client().ensureOrgLoginPolicy('o-1', REGISTRATION_AND_MFA)).resolves.toBe(
      'updated',
    );
    expect(sent).toEqual([
      { method: 'GET', orgId: 'o-1' },
      { method: 'POST', orgId: 'o-1' },
      { method: 'PUT', orgId: 'o-1' },
    ]);
    expect(calls[2]?.body).not.toHaveProperty('secondFactors');
  });

  it('refuses, writing nothing, when the inherited policy links identity providers it cannot copy', async () => {
    answers.push({
      status: 200,
      body: { policy: { ...inherited.policy, idps: [{ idpId: 'idp-1' }] } },
    });
    await expect(client().ensureOrgLoginPolicy('o-1', REGISTRATION_AND_MFA)).rejects.toThrow(
      /identity provider/,
    );
    expect(sent).toHaveLength(1);
  });
});

describe('portal login policy (sign-in without an app request lands on the portal)', () => {
  function portalClient(portalUrl: string): ZitadelAdminClient {
    return new ZitadelAdminClient({
      ZITADEL_API_URL: 'http://zitadel.test/',
      ZITADEL_PROVISIONER_TOKEN: 'pat',
      PORTAL_PUBLIC_URL: portalUrl,
    } as CoreConfig);
  }
  const custom = (extra: Record<string, unknown> = {}) => ({
    policy: {
      isDefault: false,
      allowUsernamePassword: true,
      forceMfa: true,
      mfaInitSkipLifetime: '0s',
      ...extra,
    },
  });
  const matching = (extra: Record<string, unknown> = {}) => ({
    policy: {
      isDefault: false,
      allowUsernamePassword: true,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      ...extra,
    },
  });

  it('builds the portal policy with the portal root, one trailing slash, from PORTAL_PUBLIC_URL', () => {
    const expected = {
      allowRegister: false,
      forceMfa: false,
      forceMfaLocalOnly: false,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      defaultRedirectUri: 'https://portal.example.test/',
    };
    expect(portalClient('https://portal.example.test').portalLoginPolicy()).toEqual(expected);
    expect(portalClient('https://portal.example.test/').portalLoginPolicy()).toEqual(expected);
    expect(portalClient('https://portal.example.test//').portalLoginPolicy()).toEqual(expected);
  });

  it('writes defaultRedirectUri and turns off mandatory MFA when the custom policy has neither', async () => {
    answers.push({ status: 200, body: custom() }, { status: 200, body: {} });
    const c = portalClient('https://portal.example.test');
    await expect(c.ensureOrgLoginPolicy('o-1', c.portalLoginPolicy())).resolves.toBe('updated');
    expect(sent).toEqual([
      { method: 'GET', orgId: 'o-1' },
      { method: 'PUT', orgId: 'o-1' },
    ]);
    expect(calls[1]?.body).toMatchObject({
      allowUsernamePassword: true,
      allowRegister: false,
      forceMfa: false,
      forceMfaLocalOnly: false,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      defaultRedirectUri: 'https://portal.example.test/',
    });
  });

  it('replaces a different defaultRedirectUri', async () => {
    answers.push(
      { status: 200, body: custom({ defaultRedirectUri: 'https://app.example.test/' }) },
      { status: 200, body: {} },
    );
    const c = portalClient('https://portal.example.test');
    await expect(c.ensureOrgLoginPolicy('o-1', c.portalLoginPolicy())).resolves.toBe('updated');
    expect(calls[1]?.body.defaultRedirectUri).toBe('https://portal.example.test/');
  });

  it('writes nothing when defaultRedirectUri already names the portal and MFA is not forced', async () => {
    answers.push({
      status: 200,
      body: matching({ defaultRedirectUri: 'https://portal.example.test/' }),
    });
    const c = portalClient('https://portal.example.test');
    await expect(c.ensureOrgLoginPolicy('o-1', c.portalLoginPolicy())).resolves.toBe('unchanged');
    expect(sent).toEqual([{ method: 'GET', orgId: 'o-1' }]);
  });

  it('turns off mandatory MFA on an existing portal org policy that had it forced', async () => {
    answers.push(
      {
        status: 200,
        body: custom({
          forceMfa: true,
          forceMfaLocalOnly: false,
          mfaInitSkipLifetime: '0s',
          defaultRedirectUri: 'https://portal.example.test/',
        }),
      },
      { status: 200, body: {} },
    );
    const c = portalClient('https://portal.example.test');
    await expect(c.ensureOrgLoginPolicy('o-1', c.portalLoginPolicy())).resolves.toBe('updated');
    expect(sent).toEqual([
      { method: 'GET', orgId: 'o-1' },
      { method: 'PUT', orgId: 'o-1' },
    ]);
    expect(calls[1]?.body).toMatchObject({
      allowRegister: false,
      forceMfa: false,
      forceMfaLocalOnly: false,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
    });
  });

  it('creates the custom policy with the portal URL even when the inherited one names the workspace', async () => {
    answers.push(
      {
        status: 200,
        body: {
          policy: {
            isDefault: true,
            allowUsernamePassword: true,
            defaultRedirectUri: 'https://app.example.test/',
          },
        },
      },
      { status: 200, body: {} },
    );
    const c = portalClient('https://portal.example.test');
    await expect(c.ensureOrgLoginPolicy('o-1', c.portalLoginPolicy())).resolves.toBe('created');
    expect(sent.map((s) => s.method)).toEqual(['GET', 'POST']);
    expect(calls[1]?.body.defaultRedirectUri).toBe('https://portal.example.test/');
  });
});

describe('user lock state (F1-Q4)', () => {
  it('reads a LOCKED user as inactive and locked, with the date ZITADEL last changed it', async () => {
    answers.push({
      status: 200,
      body: {
        user: {
          userId: 'u-1',
          state: 'USER_STATE_LOCKED',
          details: { resourceOwner: 'o-1', changeDate: '2026-11-20T10:00:00Z' },
        },
      },
    });

    await expect(client().getUser('u-1')).resolves.toMatchObject({
      status: 'inactive',
      locked: true,
      changedAt: new Date('2026-11-20T10:00:00Z'),
    });
  });

  it('reads a deactivated user as inactive but not locked', async () => {
    answers.push({
      status: 200,
      body: {
        user: { userId: 'u-1', state: 'USER_STATE_INACTIVE', details: { resourceOwner: 'o-1' } },
      },
    });

    await expect(client().getUser('u-1')).resolves.toMatchObject({
      status: 'inactive',
      locked: false,
      changedAt: null,
    });
  });
});

describe('lockUser and unlockUser (F1-Q5)', () => {
  it.each([
    ['lockUser', '/zitadel.user.v2.UserService/LockUser'],
    ['unlockUser', '/zitadel.user.v2.UserService/UnlockUser'],
  ] as const)('%s posts { userId } to %s', async (method, path) => {
    await client()[method]('u-1');

    expect(calls).toEqual([{ path, body: { userId: 'u-1' } }]);
    expect(sent[0]?.method).toBe('POST');
  });

  it('turns a refusal into a ZitadelHttpError with the status', async () => {
    answers.push({ status: 400, body: { code: 'failed_precondition', message: 'not active' } });

    await expect(client().lockUser('u-1')).rejects.toMatchObject({ status: 400 });
  });
});

describe('hasSignInMethod', () => {
  it('posts { userId } to ListAuthenticationMethodTypes and is true when ZITADEL lists any method', async () => {
    answers.push({
      status: 200,
      body: { authMethodTypes: ['AUTHENTICATION_METHOD_TYPE_PASSWORD'] },
    });

    await expect(client().hasSignInMethod('u-1')).resolves.toBe(true);
    expect(calls).toEqual([
      {
        path: '/zitadel.user.v2.UserService/ListAuthenticationMethodTypes',
        body: { userId: 'u-1' },
      },
    ]);
  });

  it('is true for a user who can sign in only through an external identity provider', async () => {
    answers.push({ status: 200, body: { authMethodTypes: ['AUTHENTICATION_METHOD_TYPE_IDP'] } });

    await expect(client().hasSignInMethod('u-1')).resolves.toBe(true);
  });

  it('is false for an invitee with no method (ZITADEL leaves the list out)', async () => {
    answers.push({ status: 200, body: { details: { totalResult: '0' } } });

    await expect(client().hasSignInMethod('u-1')).resolves.toBe(false);
  });
});

describe('authenticationMethodTypes (PROD-U36)', () => {
  it('answers the listed method types, and none when ZITADEL leaves the list out', async () => {
    answers.push(
      {
        status: 200,
        body: {
          authMethodTypes: [
            'AUTHENTICATION_METHOD_TYPE_PASSWORD',
            'AUTHENTICATION_METHOD_TYPE_TOTP',
          ],
        },
      },
      { status: 200, body: {} },
    );
    await expect(client().authenticationMethodTypes('u-1')).resolves.toEqual([
      'AUTHENTICATION_METHOD_TYPE_PASSWORD',
      'AUTHENTICATION_METHOD_TYPE_TOTP',
    ]);
    await expect(client().authenticationMethodTypes('u-1')).resolves.toEqual([]);
    expect(calls[0]).toEqual({
      path: ZITADEL_ENDPOINTS.listAuthenticationMethodTypes,
      body: { userId: 'u-1' },
    });
  });
});

describe('resetSecondFactors (PROD-U36)', () => {
  const FACTOR_STATES = ['AUTH_FACTOR_STATE_READY', 'AUTH_FACTOR_STATE_NOT_READY'];
  const ok = { status: 200, body: {} };

  it('removes every second factor and passkey the lists show, then ends every session', async () => {
    answers.push(
      {
        status: 200,
        body: {
          result: [
            { state: 'AUTH_FACTOR_STATE_READY', otp: {} },
            { state: 'AUTH_FACTOR_STATE_READY', u2f: { id: 'k-1', name: 'Key' } },
            { state: 'AUTH_FACTOR_STATE_NOT_READY', u2f: { id: 'k-2', name: 'Half' } },
            { state: 'AUTH_FACTOR_STATE_READY', otpSms: {} },
            { state: 'AUTH_FACTOR_STATE_READY', otpEmail: {} },
          ],
        },
      },
      ok, // RemoveTOTP
      ok, // RemoveU2F k-1
      ok, // RemoveU2F k-2
      ok, // RemoveOTPSMS
      ok, // RemoveOTPEmail
      {
        status: 200,
        body: { result: [{ id: 'p-1', state: 'PASSKEY_STATE_ACTIVE', name: 'Phone' }] },
      },
      ok, // RemovePasskey
      { status: 200, body: { sessions: [{ id: 's-1' }, { id: 's-2' }] } },
      ok, // DeleteSession s-1
      ok, // DeleteSession s-2
    );

    await expect(client().resetSecondFactors('u-1')).resolves.toEqual({
      totp: true,
      u2f: 2,
      otpSms: true,
      otpEmail: true,
      passkeys: 1,
      sessionsEnded: 2,
    });
    const sessionsQuery = {
      query: { offset: '0', limit: 100 },
      queries: [{ userIdQuery: { id: 'u-1' } }],
    };
    expect(calls).toEqual([
      {
        path: ZITADEL_ENDPOINTS.listAuthenticationFactors,
        body: { userId: 'u-1', states: FACTOR_STATES },
      },
      { path: ZITADEL_ENDPOINTS.removeTotp, body: { userId: 'u-1' } },
      { path: ZITADEL_ENDPOINTS.removeU2f, body: { userId: 'u-1', u2fId: 'k-1' } },
      { path: ZITADEL_ENDPOINTS.removeU2f, body: { userId: 'u-1', u2fId: 'k-2' } },
      { path: ZITADEL_ENDPOINTS.removeOtpSms, body: { userId: 'u-1' } },
      { path: ZITADEL_ENDPOINTS.removeOtpEmail, body: { userId: 'u-1' } },
      { path: ZITADEL_ENDPOINTS.listPasskeys, body: { userId: 'u-1' } },
      { path: ZITADEL_ENDPOINTS.removePasskey, body: { userId: 'u-1', passkeyId: 'p-1' } },
      { path: ZITADEL_ENDPOINTS.listSessions, body: sessionsQuery },
      { path: ZITADEL_ENDPOINTS.deleteSession, body: { sessionId: 's-1' } },
      { path: ZITADEL_ENDPOINTS.deleteSession, body: { sessionId: 's-2' } },
    ]);
    expect(sent.every((s) => s.method === 'POST')).toBe(true);
  });

  it('counts a remove or delete that answers 404 as already gone, so a retry finishes', async () => {
    const gone = { status: 404, body: { code: 'not_found', message: 'gone' } };
    answers.push(
      { status: 200, body: { result: [{ state: 'AUTH_FACTOR_STATE_READY', otp: {} }] } },
      gone,
      {
        status: 200,
        body: { result: [{ id: 'p-1', state: 'PASSKEY_STATE_ACTIVE', name: 'Phone' }] },
      },
      gone,
      { status: 200, body: { sessions: [{ id: 's-1' }] } },
      gone,
    );

    await expect(client().resetSecondFactors('u-1')).resolves.toEqual({
      totp: false,
      u2f: 0,
      otpSms: false,
      otpEmail: false,
      passkeys: 0,
      sessionsEnded: 0,
    });
    expect(calls.filter((c) => c.path === ZITADEL_ENDPOINTS.listSessions)).toHaveLength(1);
  });

  it('removes nothing and ends nothing when the lists are empty', async () => {
    await expect(client().resetSecondFactors('u-1')).resolves.toEqual({
      totp: false,
      u2f: 0,
      otpSms: false,
      otpEmail: false,
      passkeys: 0,
      sessionsEnded: 0,
    });
    expect(calls.map((c) => c.path)).toEqual([
      ZITADEL_ENDPOINTS.listAuthenticationFactors,
      ZITADEL_ENDPOINTS.listPasskeys,
      ZITADEL_ENDPOINTS.listSessions,
    ]);
  });

  /** Answers ListSessions with `pageOf(offset)` and every other call with {}, recording each call. */
  const sessionPages = (pageOf: (offset: number) => Array<{ id: string }>) => {
    vi.stubGlobal('fetch', (url: string, init: { body?: string }) => {
      const path = url.replace('http://zitadel.test', '');
      const body =
        init.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>);
      calls.push({ path, body });
      const offset = Number((body.query as { offset?: string } | undefined)?.offset ?? 0);
      const answer = path === ZITADEL_ENDPOINTS.listSessions ? { sessions: pageOf(offset) } : {};
      return Promise.resolve(new Response(JSON.stringify(answer), { status: 200 }));
    });
  };
  const ids = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: `s-${from + i}` }));
  const listedOffsets = () =>
    calls
      .filter((c) => c.path === ZITADEL_ENDPOINTS.listSessions)
      .map((c) => (c.body.query as { offset: string }).offset);
  const deleted = () =>
    calls.filter((c) => c.path === ZITADEL_ENDPOINTS.deleteSession).map((c) => c.body.sessionId);

  it('reads every page of sessions before deleting, and deletes the sessions past the first page', async () => {
    sessionPages((offset) => (offset === 0 ? ids(0, 100) : offset === 100 ? ids(100, 1) : []));

    await expect(client().resetSecondFactors('u-1')).resolves.toMatchObject({
      sessionsEnded: 101,
    });
    expect(listedOffsets()).toEqual(['0', '100']);
    expect(deleted()).toEqual(ids(0, 101).map((s) => s.id));
    // Every list call comes before the first delete: a delete cannot shift a page still to be read.
    const paths = calls.map((c) => c.path);
    expect(paths.lastIndexOf(ZITADEL_ENDPOINTS.listSessions)).toBeLessThan(
      paths.indexOf(ZITADEL_ENDPOINTS.deleteSession),
    );
  });

  it('keeps walking when a page repeats ids it has seen, and deletes each session once', async () => {
    // A list that ignores the offset would serve the same full page forever; here the second page repeats the first.
    sessionPages((offset) => (offset <= 100 ? ids(0, 100) : offset === 200 ? ids(100, 2) : []));

    await expect(client().resetSecondFactors('u-1')).resolves.toMatchObject({
      sessionsEnded: 102,
    });
    expect(listedOffsets()).toEqual(['0', '100', '200']);
    expect(deleted()).toEqual(ids(0, 102).map((s) => s.id));
  });

  it('gives up with an error, deleting nothing, when every page of sessions is full for 50 pages', async () => {
    sessionPages((offset) => ids(offset, 100));

    await expect(client().resetSecondFactors('u-1')).rejects.toThrow(/sessions/);
    expect(listedOffsets()).toHaveLength(50);
    expect(deleted()).toEqual([]);
  });

  it('throws a remove answered by a 404 that is not ZITADEL not_found (an unknown method path)', async () => {
    answers.push(
      { status: 200, body: { result: [{ state: 'AUTH_FACTOR_STATE_READY', otp: {} }] } },
      // The router's answer for a path it does not serve, not a ZITADEL error body.
      { status: 404, body: '404 page not found' },
    );
    await expect(client().resetSecondFactors('u-1')).rejects.toMatchObject({ status: 404 });
  });

  it('throws a list that fails, even with 404, and a remove that fails with anything but 404', async () => {
    answers.push({ status: 404, body: {} });
    await expect(client().resetSecondFactors('u-1')).rejects.toMatchObject({ status: 404 });

    answers.push(
      { status: 200, body: { result: [{ state: 'AUTH_FACTOR_STATE_READY', otp: {} }] } },
      { status: 503, body: {} },
    );
    await expect(client().resetSecondFactors('u-1')).rejects.toBeInstanceOf(ZitadelHttpError);
  });

  it('reports what it removed when ending the sessions fails afterwards (PROD-U37)', async () => {
    answers.push(
      { status: 200, body: { result: [{ state: 'AUTH_FACTOR_STATE_READY', otp: {} }] } },
      ok, // RemoveTOTP
      { status: 200, body: { result: [] } }, // ListPasskeys
      { status: 503, body: {} }, // ListSessions
    );

    const error = await client()
      .resetSecondFactors('u-1')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SecondFactorsResetIncomplete);
    expect((error as SecondFactorsResetIncomplete).removed).toEqual({
      totp: true,
      u2f: 0,
      otpSms: false,
      otpEmail: false,
      passkeys: 0,
      sessionsEnded: 0,
    });
    expect((error as SecondFactorsResetIncomplete).failure).toBeInstanceOf(ZitadelHttpError);
  });

  it('counts the sessions it ended before a later delete failed, even with no factor removed', async () => {
    answers.push(
      { status: 200, body: { result: [] } }, // ListAuthenticationFactors
      { status: 200, body: { result: [] } }, // ListPasskeys
      { status: 200, body: { sessions: [{ id: 's-1' }, { id: 's-2' }] } },
      ok, // DeleteSession s-1
      { status: 503, body: {} }, // DeleteSession s-2
    );

    const error = await client()
      .resetSecondFactors('u-1')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SecondFactorsResetIncomplete);
    expect((error as SecondFactorsResetIncomplete).removed).toMatchObject({ sessionsEnded: 1 });
  });

  it('starts no remove once the operation deadline has passed', async () => {
    answers.push({
      status: 200,
      body: { result: [{ state: 'AUTH_FACTOR_STATE_READY', otp: {} }] },
    });
    await expect(
      runWithOperationDeadline(5, async () => {
        const c = client();
        await new Promise((resolve) => setTimeout(resolve, 30));
        return c.resetSecondFactors('u-1');
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(calls.map((c) => c.path)).not.toContain(ZITADEL_ENDPOINTS.removeTotp);
  });
});

describe('deleteUser (cancel invitation)', () => {
  it('posts { userId } to DeleteUser', async () => {
    await client().deleteUser('u-1');

    expect(calls).toEqual([
      { path: '/zitadel.user.v2.UserService/DeleteUser', body: { userId: 'u-1' } },
    ]);
    expect(sent[0]?.method).toBe('POST');
  });

  it('resolves when ZITADEL answers 404: the user is already gone', async () => {
    answers.push({ status: 404, body: { code: 'not_found', message: 'User could not be found' } });

    await expect(client().deleteUser('u-1')).resolves.toBeUndefined();
  });

  it('throws any other refusal as a ZitadelHttpError with the status', async () => {
    answers.push({ status: 403, body: { code: 'permission_denied', message: 'no' } });

    await expect(client().deleteUser('u-1')).rejects.toBeInstanceOf(ZitadelHttpError);
    answers.push({ status: 500, body: {} });
    await expect(client().deleteUser('u-1')).rejects.toMatchObject({ status: 500 });
  });

  it('starts no request once the operation deadline has passed', async () => {
    await expect(
      runWithOperationDeadline(5, async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return client().deleteUser('u-1');
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(calls).toEqual([]);
  });
});

describe('ensureOrgLockoutPolicy (F1-Q4)', () => {
  const WANT = { maxPasswordAttempts: 5, maxOtpAttempts: 5 };
  const PATH = '/management/v1/policies/lockout';

  it('gives an org that inherits the default (no limits, as v4.20.1 sends it) a custom policy', async () => {
    answers.push({
      status: 200,
      body: {
        policy: { details: { sequence: '22' }, isDefault: true, showLockoutFailure: true },
        isDefault: true,
      },
    });

    await expect(client().ensureOrgLockoutPolicy('o-1', WANT)).resolves.toBe('created');

    expect(calls.map((c) => c.path)).toEqual([PATH, PATH]);
    expect(sent).toEqual([
      { method: 'GET', orgId: 'o-1' },
      { method: 'POST', orgId: 'o-1' },
    ]);
    // Every other setting is carried over; the read-only fields are not sent back.
    expect(calls[1]?.body).toEqual({ showLockoutFailure: true, ...WANT });
  });

  it('updates a custom policy whose limits differ (uint64 arrives as a string)', async () => {
    answers.push({
      status: 200,
      body: { policy: { maxPasswordAttempts: '10', maxOtpAttempts: '5' }, isDefault: false },
    });

    await expect(client().ensureOrgLockoutPolicy('o-1', WANT)).resolves.toBe('updated');

    expect(sent.map((s) => s.method)).toEqual(['GET', 'PUT']);
    expect(calls[1]?.body).toEqual(WANT);
  });

  it('leaves a matching custom policy alone', async () => {
    answers.push({
      status: 200,
      body: { policy: { maxPasswordAttempts: '5', maxOtpAttempts: '5' }, isDefault: false },
    });

    await expect(client().ensureOrgLockoutPolicy('o-1', WANT)).resolves.toBe('unchanged');

    expect(sent.map((s) => s.method)).toEqual(['GET']);
  });

  it('updates instead when another process created the custom policy first (409)', async () => {
    answers.push(
      { status: 200, body: { policy: { isDefault: true }, isDefault: true } },
      { status: 409, body: { code: 'already_exists', message: 'exists' } },
    );

    await expect(client().ensureOrgLockoutPolicy('o-1', WANT)).resolves.toBe('updated');

    expect(sent.map((s) => s.method)).toEqual(['GET', 'POST', 'PUT']);
  });
});

describe('listGrants (FU8)', () => {
  const project = { status: 200, body: { projects: [{ projectId: 'p1', name: 'business-os' }] } };

  it('refuses an omitted authorizations list when the count is positive: a broken answer is not "no roles"', async () => {
    answers.push(project, { status: 200, body: { details: { totalResult: '2' } } });

    await expect(client().listGrants('u-1', 'o-1')).rejects.toThrow(/positive count/);
  });

  it('reads an omitted list with no count (or a zero count) as no roles', async () => {
    const c = client();
    answers.push(project, { status: 200, body: {} });
    expect(await c.listGrants('u-1', 'o-1')).toEqual([]);

    answers.push({ status: 200, body: { details: { totalResult: '0' } } });
    expect(await c.listGrants('u-1', 'o-1')).toEqual([]);
  });
});

describe('operation deadline (round 4)', () => {
  const past = <T>(fn: () => Promise<T>) =>
    runWithOperationDeadline(5, async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return fn();
    });

  it('starts no mutating request once the deadline has passed, also inside setGrants after its read', async () => {
    const c = client();
    answers.push(
      { status: 200, body: { projects: [{ projectId: 'p1', name: 'business-os' }] } },
      {
        status: 200,
        body: {
          authorizations: [{ id: 'a1', organization: { id: 'o-1' }, roles: [{ key: 'sales' }] }],
        },
      },
    );

    // The read runs, then the deadline check stops the write.
    await expect(
      runWithOperationDeadline(40, async () => {
        const read = c.listGrants('u-1', 'o-1');
        await read;
        await new Promise((resolve) => setTimeout(resolve, 60));
        return c.setGrants('u-1', 'o-1', ['finance']);
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(
      calls.every(
        (x) =>
          !/Authorization(Update|Create|Delete)|UpdateAuthorization|DeleteAuthorization|CreateAuthorization/.test(
            x.path,
          ),
      ),
    ).toBe(true);

    calls.length = 0;
    const mutations: Array<() => Promise<unknown>> = [
      () => c.lockUser('u-1'),
      () => c.unlockUser('u-1'),
      () => c.deactivateUser('u-1'),
      () => c.reactivateUser('u-1'),
      () => c.sendInviteCode('u-1'),
      () => c.createHuman('o-1', { email: 'a@b.test', givenName: 'A', familyName: 'B' }),
    ];
    for (const call of mutations) {
      await expect(past(call)).rejects.toMatchObject({ status: 503 });
    }
    expect(calls).toEqual([]);
  });

  it('keeps the lease fence for the best-effort close: past it no close starts, before it the close goes out', async () => {
    const c = client();
    // Past the fence (the lease may already belong to another holder): the close outside the deadline still stops.
    await expect(
      runWithOperationDeadline(
        60_000,
        () => runOutsideOperationDeadline(() => c.lockUser('u-1')),
        Date.now() - 1,
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(calls).toEqual([]);

    // Past the deadline but inside the fence: the close is sent.
    answers.push({ status: 200, body: {} });
    await runWithOperationDeadline(
      5,
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        await runOutsideOperationDeadline(() => c.lockUser('u-1'));
      },
      Date.now() + 60_000,
    );
    expect(calls).toHaveLength(1);
  });

  it('checks the deadline after resolving the project id, right before createAuthorization (round 5)', async () => {
    const c = client();
    const target = c as unknown as { bosProjectId(): Promise<string> };
    let resolved = 0;
    vi.spyOn(target, 'bosProjectId').mockImplementation(async () => {
      // The read in setGrants resolves it at once; the second resolution (for the create) is slow.
      if (++resolved === 2) await new Promise((resolve) => setTimeout(resolve, 60));
      return 'p1';
    });
    answers.push({ status: 200, body: {} }); // no authorizations yet

    await expect(
      runWithOperationDeadline(40, () => c.setGrants('u-1', 'o-1', ['finance'])),
    ).rejects.toMatchObject({ status: 503 });
    expect(calls.some((x) => /CreateAuthorization/.test(x.path))).toBe(false);
  });
});

describe('email links go to Login V2 (PROD-U18)', () => {
  // The public auth host only serves /ui/v2/login; ZITADEL's own fallback for an invite is the v1 /ui/login page.
  function publicClient(): ZitadelAdminClient {
    return new ZitadelAdminClient({
      ZITADEL_API_URL: 'https://auth.example.test/',
      ZITADEL_PROVISIONER_TOKEN: 'pat',
    } as CoreConfig);
  }
  beforeEach(() => {
    vi.stubGlobal('fetch', (url: string, init: { body?: string }) => {
      calls.push({
        path: url.replace('https://auth.example.test', ''),
        body: init.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>),
      });
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
  });

  it('sends the invite with a Login V2 verify link (invite=true) on the auth host', async () => {
    await publicClient().sendInviteCode('u-1');
    expect(calls).toEqual([
      {
        path: ZITADEL_ENDPOINTS.createInviteCode,
        body: {
          userId: 'u-1',
          sendCode: {
            applicationName: 'Business OS',
            urlTemplate:
              'https://auth.example.test/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&invite=true',
          },
        },
      },
    ]);
  });

  it('sends the password reset with a Login V2 password/set link on the auth host', async () => {
    await publicClient().sendPasswordReset('u-1');
    expect(calls).toEqual([
      {
        path: ZITADEL_ENDPOINTS.passwordReset,
        body: {
          userId: 'u-1',
          sendLink: {
            notificationType: 'NOTIFICATION_TYPE_Email',
            urlTemplate:
              'https://auth.example.test/ui/v2/login/password/set?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}',
          },
        },
      },
    ]);
  });

  it('leaves out a link ZITADEL would refuse as over 200 characters, as before', async () => {
    // ZITADEL v4.20.8 caps url_template at 200 characters; a hostname may be longer than the room that leaves.
    const host = `${'a'.repeat(60)}.${'b'.repeat(60)}.example.test`;
    const longHost = new ZitadelAdminClient({
      ZITADEL_API_URL: `https://${host}/`,
      ZITADEL_PROVISIONER_TOKEN: 'pat',
    } as CoreConfig);
    vi.stubGlobal('fetch', (url: string, init: { body?: string }) => {
      calls.push({
        path: url.replace(`https://${host}`, ''),
        body: init.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>),
      });
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    await longHost.sendInviteCode('u-1');
    await longHost.sendPasswordReset('u-1');
    expect(calls.map((c) => c.body)).toEqual([
      { userId: 'u-1', sendCode: { applicationName: 'Business OS' } },
      { userId: 'u-1', sendLink: { notificationType: 'NOTIFICATION_TYPE_Email' } },
    ]);
  });
});

describe('own name (PROD-U34)', () => {
  it('reads given, family and display name from GetUserByID', async () => {
    answers.push({
      status: 200,
      body: {
        user: {
          userId: 'u-1',
          state: 'USER_STATE_ACTIVE',
          details: { resourceOwner: 'o-1' },
          human: {
            profile: { givenName: 'Rich', familyName: 'Moneyworth', displayName: 'Rich M' },
          },
        },
      },
    });

    await expect(client().getHumanName('u-1')).resolves.toEqual({
      givenName: 'Rich',
      familyName: 'Moneyworth',
      displayName: 'Rich M',
    });
    expect(calls).toEqual([
      { path: '/zitadel.user.v2.UserService/GetUserByID', body: { userId: 'u-1' } },
    ]);
  });

  it('answers null for a user ZITADEL does not have, or one with no human profile', async () => {
    answers.push({ status: 404, body: { code: 'not_found', message: 'User could not be found' } });
    await expect(client().getHumanName('u-1')).resolves.toBeNull();
    answers.push({
      status: 200,
      body: {
        user: { userId: 'u-1', machine: { name: 'bot' }, details: { resourceOwner: 'o-1' } },
      },
    });
    await expect(client().getHumanName('u-1')).resolves.toBeNull();
  });

  it('writes the profile names with UpdateHumanUser and nothing else of the user', async () => {
    await client().updateHumanName('u-1', {
      givenName: 'Rich',
      familyName: 'Moneyworth',
      displayName: 'Rich Moneyworth',
    });

    expect(calls).toEqual([
      {
        path: '/zitadel.user.v2.UserService/UpdateHumanUser',
        body: {
          userId: 'u-1',
          profile: { givenName: 'Rich', familyName: 'Moneyworth', displayName: 'Rich Moneyworth' },
        },
      },
    ]);
    expect(sent[0]?.method).toBe('POST');
  });

  it('turns a refusal into a ZitadelHttpError with the status', async () => {
    answers.push({ status: 400, body: { code: 'invalid_argument', message: 'bad' } });

    await expect(
      client().updateHumanName('u-1', { givenName: 'A', familyName: 'B', displayName: 'A B' }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('own sign-in methods (PROD-U34; shapes from the bos-u34 spike at v4.20.8)', () => {
  it('lists ready second factors: the authenticator app, security keys by id and name, and other one-time codes', async () => {
    answers.push({
      status: 200,
      body: {
        result: [
          { state: 'AUTH_FACTOR_STATE_READY', otp: {} },
          { state: 'AUTH_FACTOR_STATE_READY', u2f: { id: 'k-1', name: ' Linux, Chrome Headless' } },
          { state: 'AUTH_FACTOR_STATE_READY', otpEmail: {} },
          { state: 'AUTH_FACTOR_STATE_NOT_READY', u2f: { id: 'k-2', name: 'half done' } },
        ],
      },
    });

    await expect(client().listSecondFactors('u-1')).resolves.toEqual({
      authenticatorApp: true,
      securityKeys: [{ id: 'k-1', name: 'Linux, Chrome Headless' }],
      otherOneTimeCodes: 1,
    });
    expect(calls).toEqual([
      { path: '/zitadel.user.v2.UserService/ListAuthenticationFactors', body: { userId: 'u-1' } },
    ]);
  });

  it('reads an empty factor list (ZITADEL leaves `result` out) as none', async () => {
    answers.push({ status: 200, body: { details: {} } });
    await expect(client().listSecondFactors('u-1')).resolves.toEqual({
      authenticatorApp: false,
      securityKeys: [],
      otherOneTimeCodes: 0,
    });
  });

  it('lists ready passkeys by id and name', async () => {
    answers.push({
      status: 200,
      body: {
        result: [
          { id: 'p-1', state: 'AUTH_FACTOR_STATE_READY', name: ' Laptop ' },
          { id: 'p-2', state: 'AUTH_FACTOR_STATE_NOT_READY', name: 'half done' },
        ],
      },
    });
    await expect(client().listPasskeys('u-1')).resolves.toEqual([{ id: 'p-1', name: 'Laptop' }]);
    expect(calls).toEqual([
      { path: '/zitadel.user.v2.UserService/ListPasskeys', body: { userId: 'u-1' } },
    ]);
  });

  it('says whether the person has a password from ListAuthenticationMethodTypes', async () => {
    answers.push({
      status: 200,
      body: {
        authMethodTypes: ['AUTHENTICATION_METHOD_TYPE_TOTP', 'AUTHENTICATION_METHOD_TYPE_PASSWORD'],
      },
    });
    await expect(client().hasPassword('u-1')).resolves.toBe(true);
    answers.push({
      status: 200,
      body: { authMethodTypes: ['AUTHENTICATION_METHOD_TYPE_PASSKEY'] },
    });
    await expect(client().hasPassword('u-1')).resolves.toBe(false);
  });

  it("reads the org's login policy as the org (x-zitadel-orgid)", async () => {
    answers.push({
      status: 200,
      body: {
        policy: {
          allowUsernamePassword: true,
          forceMfa: true,
          secondFactors: ['SECOND_FACTOR_TYPE_OTP', 'SECOND_FACTOR_TYPE_U2F'],
          multiFactors: ['MULTI_FACTOR_TYPE_U2F_WITH_VERIFICATION'],
          passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
        },
      },
    });
    await expect(client().signInPolicy('o-1')).resolves.toEqual({
      forceMfa: true,
      passwordAllowed: true,
      authenticatorAppAllowed: true,
      securityKeysAllowed: true,
      passkeysAllowed: true,
    });
    expect(calls[0]?.path).toBe('/management/v1/policies/login');
    expect(sent[0]).toEqual({ method: 'GET', orgId: 'o-1' });
  });

  it('reads a policy with no factor lists and passwordless off as allowing none of them', async () => {
    answers.push({
      status: 200,
      body: { policy: { passwordlessType: 'PASSWORDLESS_TYPE_NOT_ALLOWED' } },
    });
    await expect(client().signInPolicy('o-1')).resolves.toEqual({
      forceMfa: false,
      passwordAllowed: false,
      authenticatorAppAllowed: false,
      securityKeysAllowed: false,
      passkeysAllowed: false,
    });
  });

  it('requires a second step when only forceMfaLocalOnly is on: staff sign in locally, not through an IdP', async () => {
    answers.push({ status: 200, body: { policy: { forceMfaLocalOnly: true } } });
    await expect(client().signInPolicy('o-1')).resolves.toMatchObject({ forceMfa: true });
  });

  it('changes the password with the current one, which ZITADEL checks', async () => {
    await client().changePassword('u-1', 'old-secret', 'new-secret');
    expect(calls).toEqual([
      {
        path: '/zitadel.user.v2.UserService/SetPassword',
        body: {
          userId: 'u-1',
          newPassword: { password: 'new-secret', changeRequired: false },
          currentPassword: 'old-secret',
        },
      },
    ]);
  });

  it('never puts a password in the error of a refused change', async () => {
    answers.push({
      status: 400,
      body: { code: 'invalid_argument', message: 'Password is invalid (COMMAND-3M0fs)' },
    });
    const error = await client()
      .changePassword('u-1', 'old-secret', 'new-secret')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZitadelHttpError);
    expect((error as Error).message).toContain('COMMAND-3M0fs');
    expect((error as Error).message).not.toMatch(/old-secret|new-secret/);
  });

  it('registers an authenticator app and returns its uri and secret', async () => {
    answers.push({
      status: 200,
      body: { details: {}, uri: 'otpauth://totp/x?secret=S', secret: 'S' },
    });
    await expect(client().registerTotp('u-1')).resolves.toEqual({
      uri: 'otpauth://totp/x?secret=S',
      secret: 'S',
    });
    expect(calls).toEqual([
      { path: '/zitadel.user.v2.UserService/RegisterTOTP', body: { userId: 'u-1' } },
    ]);
  });

  it('refuses a RegisterTOTP answer without a secret, without echoing the answer', async () => {
    answers.push({ status: 200, body: { uri: 'otpauth://totp/x?secret=LEAKME' } });
    const error = await client()
      .registerTotp('u-1')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('LEAKME');
  });

  it.each([
    [
      'VerifyTOTPRegistration',
      (c: ZitadelAdminClient) => c.verifyTotp('u-1', '123456'),
      { userId: 'u-1', code: '123456' },
    ],
    ['RemoveTOTP', (c: ZitadelAdminClient) => c.removeTotp('u-1'), { userId: 'u-1' }],
    [
      'RemoveU2F',
      (c: ZitadelAdminClient) => c.removeSecurityKey('u-1', 'k-1'),
      { userId: 'u-1', u2fId: 'k-1' },
    ],
    [
      'RemovePasskey',
      (c: ZitadelAdminClient) => c.removePasskey('u-1', 'p-1'),
      { userId: 'u-1', passkeyId: 'p-1' },
    ],
  ] as const)('posts to %s', async (rpc, call, body) => {
    await call(client());
    expect(calls).toEqual([{ path: `/zitadel.user.v2.UserService/${rpc}`, body }]);
  });

  it("reads the person's preferred login name, the name the Login V2 key pages take", async () => {
    answers.push({
      status: 200,
      body: {
        user: {
          userId: 'u-1',
          preferredLoginName: 'penny@techrida.com',
          details: { resourceOwner: 'o-1' },
        },
      },
    });
    await expect(client().preferredLoginName('u-1')).resolves.toBe('penny@techrida.com');
    expect(calls).toEqual([
      { path: '/zitadel.user.v2.UserService/GetUserByID', body: { userId: 'u-1' } },
    ]);
    answers.push({ status: 404, body: { code: 'not_found', message: 'User could not be found' } });
    await expect(client().preferredLoginName('u-1')).resolves.toBeNull();
  });
});

describe('machine users (X-S08)', () => {
  it('Q1 createMachineUser asks for JWT access tokens in the given org', async () => {
    answers.push({ status: 200, body: { id: 'zit-machine-1' } });

    await expect(client().createMachineUser('org-1', 'bos-api-1', 'Website leads')).resolves.toBe(
      'zit-machine-1',
    );
    expect(calls).toEqual([
      {
        path: '/zitadel.user.v2.UserService/CreateUser',
        body: {
          organizationId: 'org-1',
          username: 'bos-api-1',
          machine: {
            name: 'Website leads',
            description: 'Business OS API client',
            accessTokenType: 'ACCESS_TOKEN_TYPE_JWT',
          },
        },
      },
    ]);
  });

  it('Q2 addSecret returns the secret', async () => {
    answers.push({ status: 200, body: { clientSecret: 's' } });

    await expect(client().addSecret('zit-machine-1')).resolves.toBe('s');
    expect(calls).toEqual([
      { path: '/zitadel.user.v2.UserService/AddSecret', body: { userId: 'zit-machine-1' } },
    ]);
  });
});

describe('session factors (X-C06)', () => {
  it('reads the first-factor times of a session', async () => {
    answers.push({
      status: 200,
      body: {
        session: {
          id: 's-1',
          factors: {
            user: { id: 'u-1', verifiedAt: '2026-12-05T10:00:00Z' },
            password: { verifiedAt: '2026-12-05T10:00:05Z' },
            webAuthN: { verifiedAt: '2026-12-05T10:00:09Z' },
            totp: { verifiedAt: '2026-12-05T10:00:10Z' },
          },
        },
      },
    });

    // A webAuthN check without userVerified is a security key as second factor, not a passkey sign-in.
    await expect(client().getSessionFactors('s-1')).resolves.toEqual({
      userId: 'u-1',
      passwordAt: 1796464805,
      passkeyAt: null,
      identityProviderAt: null,
    });
    expect(calls).toEqual([
      { path: '/zitadel.session.v2.SessionService/GetSession', body: { sessionId: 's-1' } },
    ]);
  });

  it('reads a session without factors as all nulls', async () => {
    answers.push({ status: 200, body: { session: { id: 's-1' } } });
    await expect(client().getSessionFactors('s-1')).resolves.toEqual({
      userId: null,
      passwordAt: null,
      passkeyAt: null,
      identityProviderAt: null,
    });
  });

  it('ends a session; an already ended one is fine', async () => {
    await expect(client().endSession('s-1')).resolves.toBeUndefined();
    expect(calls).toEqual([{ path: ZITADEL_ENDPOINTS.deleteSession, body: { sessionId: 's-1' } }]);

    answers.push({ status: 404, body: { code: 'not_found', message: 'gone' } });
    await expect(client().endSession('s-1')).resolves.toBeUndefined();

    answers.push({ status: 500, body: { message: 'boom' } });
    await expect(client().endSession('s-1')).rejects.toBeInstanceOf(ZitadelHttpError);
  });

  // R-20: the sign-in check treats a TypeError as ZITADEL unreachable (allowed); a refusal must stay a refusal.
  it.each([
    [403, 'a refusal'],
    [500, 'a server error'],
  ])('keeps the status of a %s answer whose body cannot be read (%s)', async (status) => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve({
        status,
        ok: false,
        text: () => Promise.reject(new TypeError('terminated')),
      }),
    );
    const err = await client()
      .getSessionFactors('s-1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZitadelHttpError);
    expect((err as ZitadelHttpError).status).toBe(status);
  });
});
