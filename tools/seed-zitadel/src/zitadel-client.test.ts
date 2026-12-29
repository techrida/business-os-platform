import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import {
  ENDPOINTS,
  FORCE_MFA_POLICY,
  MESSAGE_FOOTER,
  MESSAGE_TEXT_FIELDS,
  MESSAGE_TEXT_TYPES,
  PORTAL_LOGIN_POLICY,
  ZitadelClient,
  ZitadelError,
  createFetchTransport,
  createInternalHttpTransport,
  BOS_LABEL_COLORS,
  EMAIL_LOGO,
  ZITADEL_DEFAULT_LABEL_COLORS,
  type MessageText,
  type Transport,
} from './zitadel-client.js';
import { BOS_MESSAGE_TEXTS } from './message-texts.js';

interface Call {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  body: unknown;
  headers: Record<string, string> | undefined;
}

// An answer is a plain value, an Error (rejects), or a function of the call (for answers that
// depend on the request, such as "reject the first condition shape").
function recording(answers: Record<string, unknown>): { transport: Transport; calls: Call[] } {
  const calls: Call[] = [];
  const answer = (call: Call): Promise<unknown> => {
    calls.push(call);
    try {
      const raw = answers[call.path];
      const value = typeof raw === 'function' ? (raw as (c: Call) => unknown)(call) : raw;
      if (value instanceof Error) return Promise.reject(value);
      return Promise.resolve(value ?? {});
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
  return {
    calls,
    transport: {
      post: (path, body, headers) => answer({ method: 'POST', path, body, headers }),
      get: (path, headers) => answer({ method: 'GET', path, body: undefined, headers }),
      put: (path, body, headers) => answer({ method: 'PUT', path, body, headers }),
    },
  };
}

const client = (transport: Transport): ZitadelClient =>
  new ZitadelClient({ transport, baseUrl: 'https://auth.localhost', projectionWaitMs: 0 });

describe('ZitadelClient request shapes', () => {
  it('creates the OIDC app as a confidential web + code client (secret basic) with JWT access tokens and role assertion', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.createApp]: {
        applicationId: 'a1',
        oidcConfiguration: { clientId: 'c1', clientSecret: 's1' },
      },
    });
    const app = await client(transport).createOidcApp('p1', {
      name: 'workspace',
      redirectUris: ['https://app.localhost/auth/callback'],
      postLogoutRedirectUris: ['https://app.localhost/'],
    });
    expect(app.clientId).toBe('c1');
    expect(app.clientSecret).toBe('s1');
    expect(app.authMethodType).toBe('OIDC_AUTH_METHOD_TYPE_BASIC');
    expect(app.grantTypes).toEqual([
      'OIDC_GRANT_TYPE_AUTHORIZATION_CODE',
      'OIDC_GRANT_TYPE_REFRESH_TOKEN',
    ]);
    expect(calls[0]?.body).toMatchObject({
      projectId: 'p1',
      oidcConfiguration: {
        responseTypes: ['OIDC_RESPONSE_TYPE_CODE'],
        grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'],
        applicationType: 'OIDC_APP_TYPE_WEB',
        authMethodType: 'OIDC_AUTH_METHOD_TYPE_BASIC',
        accessTokenType: 'OIDC_TOKEN_TYPE_JWT',
        accessTokenRoleAssertion: true,
        developmentMode: true,
      },
    });
  });

  it('refuses a created app whose answer carries no client secret', async () => {
    const { transport } = recording({
      [ENDPOINTS.createApp]: { applicationId: 'a1', oidcConfiguration: { clientId: 'c1' } },
    });
    await expect(
      client(transport).createOidcApp('p1', {
        name: 'workspace',
        redirectUris: ['https://app.localhost/auth/callback'],
        postLogoutRedirectUris: ['https://app.localhost/'],
      }),
    ).rejects.toThrow(/CreateApplication/);
  });

  it('reads the auth method of an OIDC app; an absent one is BASIC (proto3 JSON omits enum 0)', async () => {
    const listed = (oidcConfiguration: object) =>
      recording({
        [ENDPOINTS.listApps]: {
          applications: [{ applicationId: 'a2', name: 'workspace', oidcConfiguration }],
        },
      });
    const pub = listed({ clientId: 'c2', authMethodType: 'OIDC_AUTH_METHOD_TYPE_NONE' });
    expect((await client(pub.transport).findOidcApp('p1', 'workspace'))?.authMethodType).toBe(
      'OIDC_AUTH_METHOD_TYPE_NONE',
    );
    const basic = listed({ clientId: 'c2' });
    expect((await client(basic.transport).findOidcApp('p1', 'workspace'))?.authMethodType).toBe(
      'OIDC_AUTH_METHOD_TYPE_BASIC',
    );
  });

  it('generates a client secret for an app (GenerateClientSecret)', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.generateClientSecret]: {
        clientSecret: 's2',
        creationDate: '2026-12-04T00:00:00Z',
      },
    });
    expect(await client(transport).generateOidcClientSecret('p1', 'a2')).toBe('s2');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/zitadel.application.v2.ApplicationService/GenerateClientSecret');
    expect(calls[0]?.body).toEqual({ applicationId: 'a2', projectId: 'p1' });
  });

  it('switches the auth method of an app to client secret basic, resending its grant types (UpdateApplication)', async () => {
    const { transport, calls } = recording({});
    await client(transport).setOidcAppSecretBasic('p1', 'a2');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/zitadel.application.v2.ApplicationService/UpdateApplication');
    // Exact body: any other OIDC field sent here would overwrite the app's setting. The grant types must be there:
    // ZITADEL v4.20.8 resets an update without them to the code grant alone, and every refresh then fails.
    expect(calls[0]?.body).toEqual({
      applicationId: 'a2',
      projectId: 'p1',
      oidcConfiguration: {
        authMethodType: 'OIDC_AUTH_METHOD_TYPE_BASIC',
        grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'],
      },
    });
  });

  it('sets only the grant types of an app to code + refresh token (UpdateApplication)', async () => {
    const { transport, calls } = recording({});
    await client(transport).setOidcAppGrantTypes('p1', 'a2');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/zitadel.application.v2.ApplicationService/UpdateApplication');
    expect(calls[0]?.body).toEqual({
      applicationId: 'a2',
      projectId: 'p1',
      oidcConfiguration: {
        grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'],
      },
    });
  });

  it('reads the grant types of an OIDC app (absent means none)', async () => {
    const listed = (oidcConfiguration: object) =>
      recording({
        [ENDPOINTS.listApps]: {
          applications: [{ applicationId: 'a2', name: 'workspace', oidcConfiguration }],
        },
      });
    const codeOnly = listed({ clientId: 'c2', grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE'] });
    expect((await client(codeOnly.transport).findOidcApp('p1', 'workspace'))?.grantTypes).toEqual([
      'OIDC_GRANT_TYPE_AUTHORIZATION_CODE',
    ]);
    const bare = listed({ clientId: 'c2' });
    expect((await client(bare.transport).findOidcApp('p1', 'workspace'))?.grantTypes).toEqual([]);
  });

  it('creates a production OIDC app with development mode off when asked', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.createApp]: {
        applicationId: 'a1',
        oidcConfiguration: { clientId: 'c1', clientSecret: 's1' },
      },
    });
    await client(transport).createOidcApp('p1', {
      name: 'workspace',
      redirectUris: ['https://app.bos.techrida.com/auth/callback'],
      postLogoutRedirectUris: ['https://app.bos.techrida.com/'],
      developmentMode: false,
    });
    expect(calls[0]?.body).toMatchObject({ oidcConfiguration: { developmentMode: false } });
  });

  it('reports development mode only when ListApplications says it is on', async () => {
    const listed = (oidcConfiguration: object) =>
      recording({
        [ENDPOINTS.listApps]: {
          applications: [{ applicationId: 'a2', name: 'portal', oidcConfiguration }],
        },
      });
    const on = listed({ clientId: 'c2', developmentMode: true });
    expect((await client(on.transport).findOidcApp('p1', 'portal'))?.developmentMode).toBe(true);
    const off = listed({ clientId: 'c2' });
    expect(await client(off.transport).findOidcApp('p1', 'portal')).not.toHaveProperty(
      'developmentMode',
    );
  });

  it('sends development mode with the redirect lists only when it is given', async () => {
    const { transport, calls } = recording({});
    await client(transport).setOidcAppRedirects('p1', 'a2', {
      redirectUris: ['https://portal.bos.techrida.com/auth/callback'],
      postLogoutRedirectUris: ['https://portal.bos.techrida.com/'],
      developmentMode: false,
    });
    expect(calls[0]?.body).toEqual({
      applicationId: 'a2',
      projectId: 'p1',
      oidcConfiguration: {
        grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'],
        redirectUris: ['https://portal.bos.techrida.com/auth/callback'],
        postLogoutRedirectUris: ['https://portal.bos.techrida.com/'],
        developmentMode: false,
      },
    });
  });

  it('reads an OIDC app with its redirect lists (absent lists mean empty)', async () => {
    const listed = (oidcConfiguration: object) => ({
      applications: [{ applicationId: 'a2', name: 'Business OS portal', oidcConfiguration }],
    });
    const full = recording({
      [ENDPOINTS.listApps]: listed({
        clientId: 'c2',
        accessTokenType: 'OIDC_TOKEN_TYPE_JWT',
        redirectUris: ['https://portal.localhost/auth/callback'],
        postLogoutRedirectUris: ['https://portal.localhost/'],
      }),
    });
    expect(await client(full.transport).findOidcApp('p1', 'Business OS portal')).toEqual({
      id: 'a2',
      clientId: 'c2',
      accessTokenType: 'OIDC_TOKEN_TYPE_JWT',
      authMethodType: 'OIDC_AUTH_METHOD_TYPE_BASIC',
      grantTypes: [],
      redirectUris: ['https://portal.localhost/auth/callback'],
      postLogoutRedirectUris: ['https://portal.localhost/'],
    });
    const bare = recording({
      [ENDPOINTS.listApps]: listed({ clientId: 'c2', accessTokenType: 'OIDC_TOKEN_TYPE_JWT' }),
    });
    const app = await client(bare.transport).findOidcApp('p1', 'Business OS portal');
    expect(app?.redirectUris).toEqual([]);
    expect(app?.postLogoutRedirectUris).toEqual([]);
  });

  it('replaces the two redirect lists of an OIDC app, resending its grant types (UpdateApplication)', async () => {
    const { transport, calls } = recording({});
    await client(transport).setOidcAppRedirects('p1', 'a2', {
      redirectUris: [
        'https://portal.localhost/auth/callback',
        'https://portal.x.localhost/auth/callback',
      ],
      postLogoutRedirectUris: ['https://portal.localhost/'],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/zitadel.application.v2.ApplicationService/UpdateApplication');
    // Exact body: any other OIDC field sent here would overwrite the app's setting. The grant types must be there:
    // ZITADEL v4.20.8 resets an update without them to the code grant alone, and every refresh then fails.
    expect(calls[0]?.body).toEqual({
      applicationId: 'a2',
      projectId: 'p1',
      oidcConfiguration: {
        grantTypes: ['OIDC_GRANT_TYPE_AUTHORIZATION_CODE', 'OIDC_GRANT_TYPE_REFRESH_TOKEN'],
        redirectUris: [
          'https://portal.localhost/auth/callback',
          'https://portal.x.localhost/auth/callback',
        ],
        postLogoutRedirectUris: ['https://portal.localhost/'],
      },
    });
  });

  it('creates the project with role assertion on', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.createProject]: { projectId: 'p1' } });
    await client(transport).createProject('org1', 'business-os');
    expect(calls[0]?.body).toMatchObject({
      organizationId: 'org1',
      name: 'business-os',
      projectRoleAssertion: true,
    });
  });

  it('creates the project requiring an authorization (a role) to sign in (CR-02)', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.createProject]: { projectId: 'p1' } });
    await client(transport).createProject('org1', 'business-os');
    expect(calls[0]?.body).toMatchObject({ authorizationRequired: true });
  });

  it('reports whether an existing project requires an authorization (absent means false)', async () => {
    const project = (extra: object) => ({
      projects: [{ projectId: 'p1', organizationId: 'org1', name: 'business-os', ...extra }],
    });
    const off = recording({ [ENDPOINTS.listProjects]: project({}) });
    expect(
      (await client(off.transport).findProject('org1', 'business-os'))?.authorizationRequired,
    ).toBe(false);
    const on = recording({ [ENDPOINTS.listProjects]: project({ authorizationRequired: true }) });
    expect(
      (await client(on.transport).findProject('org1', 'business-os'))?.authorizationRequired,
    ).toBe(true);
  });

  it('turns authorizationRequired on for an existing project without touching other flags', async () => {
    const { transport, calls } = recording({});
    await client(transport).enableAuthorizationRequired('p1');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe(ENDPOINTS.updateProject);
    expect(calls[0]?.body).toEqual({ projectId: 'p1', authorizationRequired: true });
  });

  it('creates machine users with JWT access tokens', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.createUser]: { id: 'u1' } });
    await client(transport).createMachineUser({
      orgId: 'o',
      username: 'bos-loadtest',
      name: 'n',
      description: 'd',
    });
    expect(calls[0]?.body).toMatchObject({ machine: { accessTokenType: 'ACCESS_TOKEN_TYPE_JWT' } });
  });

  it('marks human emails verified and does not force a password change', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.createUser]: { id: 'u1' },
      [ENDPOINTS.listUsers]: {
        result: [{ userId: 'u1', preferredLoginName: 'founder@dev.bos.test' }],
      },
    });
    const user = await client(transport).createHumanUser({
      orgId: 'o',
      username: 'founder@dev.bos.test',
      email: 'founder@dev.bos.test',
      givenName: 'Dev',
      familyName: 'Founder',
      password: 'x'.repeat(24),
    });
    expect(user.preferredLoginName).toBe('founder@dev.bos.test');
    expect(calls[0]?.body).toMatchObject({
      human: { email: { isVerified: true }, password: { changeRequired: false } },
    });
  });

  it('sends the org id header for management v1 calls', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listOrgMembers]: { result: [{ userId: 'u1', roles: ['ORG_USER_MANAGER'] }] },
    });
    const roles = await client(transport).listOrgMemberRoles('org1', 'u1');
    expect(roles).toEqual(['ORG_USER_MANAGER']);
    expect(calls[0]?.headers).toEqual({ 'x-zitadel-orgid': 'org1' });
  });

  it('reads and adds instance (IAM) members through admin v1, with no org header', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listIamMembers]: {
        result: [
          { userId: 'u0', roles: ['IAM_OWNER'] },
          { userId: 'u1', roles: ['IAM_ORG_MANAGER'] },
        ],
      },
    });
    const api = client(transport);
    await expect(api.listIamMemberRoles('u1')).resolves.toEqual(['IAM_ORG_MANAGER']);
    await expect(api.listIamMemberRoles('u9')).resolves.toBeUndefined();
    await api.addIamMember('u2', ['IAM_ORG_MANAGER']);
    expect(calls.map((c) => [c.method, c.path, c.body, c.headers])).toEqual([
      ['POST', '/admin/v1/members/_search', {}, undefined],
      ['POST', '/admin/v1/members/_search', {}, undefined],
      ['POST', '/admin/v1/members', { userId: 'u2', roles: ['IAM_ORG_MANAGER'] }, undefined],
    ]);
  });

  it('rejects responses that do not match the expected shape', async () => {
    const { transport } = recording({ [ENDPOINTS.createProject]: { nope: true } });
    await expect(client(transport).createProject('o', 'n')).rejects.toThrow(/CreateProject/);
  });
});

describe('ensureStaffLoginPolicy (management v1 login policy, CR-02)', () => {
  // What GET /management/v1/policies/login returns for an org that inherits the instance default.
  const inherited = {
    isDefault: true,
    policy: {
      isDefault: true,
      allowUsernamePassword: true,
      allowRegister: true,
      allowExternalIdp: true,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      passwordCheckLifetime: '864000s',
      secondFactors: ['SECOND_FACTOR_TYPE_OTP'],
      multiFactors: ['MULTI_FACTOR_TYPE_U2F_WITH_VERIFICATION'],
      details: { sequence: '1' },
    },
  };

  it('creates a custom org policy from the inherited one with private password reset and registration off', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.orgLoginPolicy]: inherited });
    const changed = await client(transport).ensureStaffLoginPolicy('staff-org');
    expect(changed).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(calls.every((c) => c.path === ENDPOINTS.orgLoginPolicy)).toBe(true);
    expect(calls.every((c) => c.headers?.['x-zitadel-orgid'] === 'staff-org')).toBe(true);
    expect(calls[1]?.body).toEqual({
      allowUsernamePassword: true,
      allowRegister: false,
      hidePasswordReset: false,
      ignoreUnknownUsernames: true,
      allowExternalIdp: true,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      passwordCheckLifetime: '864000s',
      secondFactors: ['SECOND_FACTOR_TYPE_OTP'],
      multiFactors: ['MULTI_FACTOR_TYPE_U2F_WITH_VERIFICATION'],
    });
  });

  it('updates an existing custom org policy, keeping every other setting', async () => {
    const custom = {
      isDefault: false,
      policy: { ...inherited.policy, isDefault: false, forceMfa: true, hidePasswordReset: true },
    };
    const { transport, calls } = recording({ [ENDPOINTS.orgLoginPolicy]: custom });
    expect(await client(transport).ensureStaffLoginPolicy('staff-org')).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
    // Update has no factor lists (they are managed by their own endpoints) and must not drop the rest.
    expect(calls[1]?.body).toEqual({
      allowUsernamePassword: true,
      allowRegister: false,
      hidePasswordReset: false,
      ignoreUnknownUsernames: true,
      allowExternalIdp: true,
      forceMfa: true,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      passwordCheckLifetime: '864000s',
    });
  });

  it('only reads when the desired policy is already applied', async () => {
    const off = {
      isDefault: false,
      policy: {
        ...inherited.policy,
        isDefault: false,
        allowRegister: false,
        ignoreUnknownUsernames: true,
      },
    };
    const { transport, calls } = recording({ [ENDPOINTS.orgLoginPolicy]: off });
    expect(await client(transport).ensureStaffLoginPolicy('staff-org')).toBe(false);
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('refuses to copy identity-provider links into a custom policy instead of dropping them', async () => {
    const withIdp = { ...inherited, policy: { ...inherited.policy, idps: [{ idpId: 'i1' }] } };
    const { transport, calls } = recording({ [ENDPOINTS.orgLoginPolicy]: withIdp });
    await expect(client(transport).ensureStaffLoginPolicy('o')).rejects.toThrow(
      /identity provider/i,
    );
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });
});

describe('ensureOrgLoginPolicy (pins the customer org policy)', () => {
  const inherited = {
    isDefault: true,
    policy: {
      isDefault: true,
      allowUsernamePassword: true,
      allowRegister: false,
      allowExternalIdp: true,
      forceMfa: true,
      forceMfaLocalOnly: false,
      mfaInitSkipLifetime: '0s',
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      passwordCheckLifetime: '864000s',
      secondFactors: ['SECOND_FACTOR_TYPE_OTP'],
      multiFactors: [],
    },
  };
  const custom = (over: Record<string, unknown>) => ({
    isDefault: false,
    policy: { ...inherited.policy, isDefault: false, forceMfa: false, ...over },
  });

  it('turns an inherited policy into a custom one even when the values already match', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.orgLoginPolicy]: inherited });
    expect(await client(transport).ensureOrgLoginPolicy('cust-org', PORTAL_LOGIN_POLICY)).toBe(
      true,
    );
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(calls.every((c) => c.headers?.['x-zitadel-orgid'] === 'cust-org')).toBe(true);
    expect(calls[1]?.body).toEqual({
      hidePasswordReset: false,
      ignoreUnknownUsernames: false,
      allowUsernamePassword: true,
      allowExternalIdp: true,
      mfaInitSkipLifetime: '0s',
      passwordCheckLifetime: '864000s',
      ...PORTAL_LOGIN_POLICY,
      secondFactors: ['SECOND_FACTOR_TYPE_OTP'],
      multiFactors: [],
    });
  });

  it('updates a custom policy that differs, keeping every other setting', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.orgLoginPolicy]: custom({ allowRegister: true, forceMfa: false }),
    });
    expect(await client(transport).ensureOrgLoginPolicy('cust-org', PORTAL_LOGIN_POLICY)).toBe(
      true,
    );
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
    expect(calls[1]?.body).toEqual({
      hidePasswordReset: false,
      ignoreUnknownUsernames: false,
      allowUsernamePassword: true,
      allowExternalIdp: true,
      mfaInitSkipLifetime: '0s',
      passwordCheckLifetime: '864000s',
      ...PORTAL_LOGIN_POLICY,
    });
  });

  it('keeps the private-reset settings ensureStaffLoginPolicy set when it pins the portal policy', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.orgLoginPolicy]: custom({
        forceMfa: true,
        hidePasswordReset: false,
        ignoreUnknownUsernames: true,
      }),
    });
    expect(await client(transport).ensureOrgLoginPolicy('staff-org', PORTAL_LOGIN_POLICY)).toBe(
      true,
    );
    expect(calls[1]?.body).toEqual(
      expect.objectContaining({
        hidePasswordReset: false,
        ignoreUnknownUsernames: true,
        forceMfa: false,
        passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      }),
    );
  });

  it('sends nothing but the read when a custom policy already matches', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.orgLoginPolicy]: custom({}) });
    expect(await client(transport).ensureOrgLoginPolicy('cust-org', PORTAL_LOGIN_POLICY)).toBe(
      false,
    );
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it.each([
    ['forceMfaLocalOnly'],
    ['allowRegister'],
    ['forceMfa', 'forceMfaLocalOnly', 'allowRegister'],
  ])(
    'does not rewrite a matching custom policy with omitted protobuf defaults: %j',
    async (...omitted) => {
      const policy: Record<string, unknown> = { ...custom({}).policy };
      for (const key of omitted) delete policy[key];
      const { transport, calls } = recording({
        [ENDPOINTS.orgLoginPolicy]: (call: Call) =>
          call.method === 'GET'
            ? { policy }
            : new ZitadelError(call.path, 400, '9 Errors.Org.LoginPolicy.NotChanged (Org-5M9vdd)'),
      });

      expect(await client(transport).ensureOrgLoginPolicy('cust-org', PORTAL_LOGIN_POLICY)).toBe(
        false,
      );
      expect(calls.map((c) => c.method)).toEqual(['GET']);
    },
  );

  it('keeps an unrelated code9 error visible when the custom policy needs an update', async () => {
    const failure = new ZitadelError(ENDPOINTS.orgLoginPolicy, 400, '9 permission precondition');
    const { transport, calls } = recording({
      [ENDPOINTS.orgLoginPolicy]: (call: Call) =>
        call.method === 'GET' ? custom({ forceMfa: true }) : failure,
    });

    await expect(
      client(transport).ensureOrgLoginPolicy('cust-org', PORTAL_LOGIN_POLICY),
    ).rejects.toBe(failure);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  });

  it('updates a custom policy whose omitted false boolean differs from a true patch', async () => {
    // Protobuf JSON omits false: forceMfa is absent here, so it is false and must be updated when forced.
    const { forceMfa: _omit, ...rest } = inherited.policy;
    const { transport, calls } = recording({
      [ENDPOINTS.orgLoginPolicy]: { isDefault: false, policy: { ...rest, isDefault: false } },
    });
    expect(
      await client(transport).ensureOrgLoginPolicy('cust-org', {
        ...PORTAL_LOGIN_POLICY,
        forceMfa: true,
      }),
    ).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  });

  it('falls back to an update when the custom policy appeared during the create', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.orgLoginPolicy]: (call: Call) =>
        call.method === 'POST'
          ? new ZitadelError(ENDPOINTS.orgLoginPolicy, 409, 'already_exists')
          : inherited,
    });
    expect(await client(transport).ensureOrgLoginPolicy('cust-org', PORTAL_LOGIN_POLICY)).toBe(
      true,
    );
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'PUT']);
  });

  it('refuses to copy identity-provider links into a custom policy', async () => {
    const withIdp = { ...inherited, policy: { ...inherited.policy, idps: [{ idpId: 'i1' }] } };
    const { transport, calls } = recording({ [ENDPOINTS.orgLoginPolicy]: withIdp });
    await expect(
      client(transport).ensureOrgLoginPolicy('cust-org', PORTAL_LOGIN_POLICY),
    ).rejects.toThrow(/identity provider/i);
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });
});

const zitadelError = (path: string, status: number, detail: string): ZitadelError =>
  new ZitadelError(path, status, detail);

describe('ZitadelClient P1 additions: TOTP', () => {
  it('registerTotp POSTs to the user v2 totp path and returns uri and secret', async () => {
    const path = ENDPOINTS.registerTotp('u1');
    const { transport, calls } = recording({
      [path]: { uri: 'otpauth://totp/x?secret=ABC', secret: 'ABC' },
    });
    const reg = await client(transport).registerTotp('u1');
    expect(reg).toEqual({ uri: 'otpauth://totp/x?secret=ABC', secret: 'ABC' });
    expect(calls).toEqual([
      { method: 'POST', path: '/v2/users/u1/totp', body: {}, headers: undefined },
    ]);
  });

  it('registerTotp rejects an answer without a secret', async () => {
    const { transport } = recording({ [ENDPOINTS.registerTotp('u1')]: { uri: 'x' } });
    await expect(client(transport).registerTotp('u1')).rejects.toThrow(/RegisterTOTP/);
  });

  it('verifyTotpRegistration POSTs the code', async () => {
    const { transport, calls } = recording({});
    await client(transport).verifyTotpRegistration('u1', '287082');
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/v2/users/u1/totp/verify',
        body: { code: '287082' },
        headers: undefined,
      },
    ]);
  });

  it('listAuthMethods GETs the method types and defaults to none', async () => {
    const path = ENDPOINTS.listAuthMethods('u1');
    const { transport, calls } = recording({
      [path]: {
        authMethodTypes: ['AUTHENTICATION_METHOD_TYPE_PASSWORD', 'AUTHENTICATION_METHOD_TYPE_TOTP'],
      },
    });
    const methods = await client(transport).listAuthMethods('u1');
    expect(methods).toContain('AUTHENTICATION_METHOD_TYPE_TOTP');
    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/v2/users/u1/authentication_methods',
        body: undefined,
        headers: undefined,
      },
    ]);
    // Protobuf JSON omits empty arrays.
    expect(await client(recording({}).transport).listAuthMethods('u1')).toEqual([]);
  });

  it('encodes user ids in paths', async () => {
    const { transport, calls } = recording({});
    await client(transport).verifyTotpRegistration('a/b', '1');
    expect(calls[0]?.path).toBe('/v2/users/a%2Fb/totp/verify');
  });
});

describe('ZitadelClient P1 additions: login policy and second factors', () => {
  const policy = {
    allowUsernamePassword: true,
    passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
    hidePasswordReset: true,
    defaultRedirectUri: 'https://app.localhost/',
    isDefault: true,
    details: { sequence: '4' },
  };

  it('getLoginPolicy GETs the policy object', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.loginPolicy]: { policy } });
    expect(await client(transport).getLoginPolicy()).toEqual(policy);
    expect(calls).toEqual([
      { method: 'GET', path: '/admin/v1/policies/login', body: undefined, headers: undefined },
    ]);
  });

  it('updateLoginPolicy PUTs the existing fields plus the MFA patch, without read-only fields', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.loginPolicy]: { policy } });
    const changed = await client(transport).updateLoginPolicy(FORCE_MFA_POLICY);
    expect(changed).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
    const put = calls[1];
    expect(put?.path).toBe('/admin/v1/policies/login');
    expect(put?.body).toEqual({
      allowUsernamePassword: true,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      hidePasswordReset: true,
      defaultRedirectUri: 'https://app.localhost/',
      forceMfa: true,
      forceMfaLocalOnly: false,
      mfaInitSkipLifetime: '0s',
    });
  });

  it('updateLoginPolicy does not write when the policy already matches (missing false/0s count as equal)', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.loginPolicy]: { policy: { ...policy, forceMfa: true } },
    });
    expect(await client(transport).updateLoginPolicy(FORCE_MFA_POLICY)).toBe(false);
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('updateLoginPolicy treats a "not changed" answer as success but rethrows other errors', async () => {
    const get = { policy };
    const notChanged = recording({
      [ENDPOINTS.loginPolicy]: (call: Call) =>
        call.method === 'GET'
          ? get
          : zitadelError(call.path, 400, 'COMMAND-3Nf2t Policy not changed'),
    });
    expect(await client(notChanged.transport).updateLoginPolicy(FORCE_MFA_POLICY)).toBe(false);

    const denied = recording({
      [ENDPOINTS.loginPolicy]: (call: Call) =>
        call.method === 'GET' ? get : zitadelError(call.path, 403, 'permission_denied'),
    });
    await expect(client(denied.transport).updateLoginPolicy(FORCE_MFA_POLICY)).rejects.toThrow(
      /403/,
    );
  });

  it('addSecondFactor POSTs the type and reports true', async () => {
    const { transport, calls } = recording({});
    expect(await client(transport).addSecondFactor('SECOND_FACTOR_TYPE_OTP')).toBe(true);
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/admin/v1/policies/login/second_factors',
        body: { type: 'SECOND_FACTOR_TYPE_OTP' },
        headers: undefined,
      },
    ]);
  });

  it('addSecondFactor counts "already exists" (409 or message) as success and rethrows others', async () => {
    const path = ENDPOINTS.loginSecondFactors;
    for (const err of [
      zitadelError(path, 409, 'already_exists'),
      zitadelError(path, 400, 'COMMAND-Eg2ds MFA type already exists'),
    ]) {
      const { transport } = recording({ [path]: err });
      expect(await client(transport).addSecondFactor('SECOND_FACTOR_TYPE_OTP')).toBe(false);
    }
    const { transport } = recording({ [path]: zitadelError(path, 500, 'boom') });
    await expect(client(transport).addSecondFactor('SECOND_FACTOR_TYPE_OTP')).rejects.toThrow(
      /500/,
    );
  });
});

describe('proto3-omitted policy defaults', () => {
  it.each([
    ['passwordlessType', 0],
    ['defaultRedirectUri', ''],
    ['passwordlessType', 'PASSWORDLESS_TYPE_NOT_ALLOWED'],
    ['forceMfa', false],
    ['mfaInitSkipLifetime', '0s'],
  ])('does not rewrite an omitted default %s=%s', async (field, value) => {
    const { transport, calls } = recording({ [ENDPOINTS.loginPolicy]: { policy: {} } });
    expect(await client(transport).updateLoginPolicy({ [field]: value })).toBe(false);
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it.each([
    ['passwordlessType', 1],
    ['defaultRedirectUri', 'https://app.localhost/'],
    ['passwordlessType', 'PASSWORDLESS_TYPE_ALLOWED'],
    ['forceMfa', true],
    ['mfaInitSkipLifetime', '60s'],
    ['defaultRedirectUri', 'PASSWORDLESS_TYPE_NOT_ALLOWED'],
  ])('updates an omitted field for a non-default %s=%s', async (field, value) => {
    const { transport, calls } = recording({ [ENDPOINTS.loginPolicy]: { policy: {} } });
    expect(await client(transport).updateLoginPolicy({ [field]: value })).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  });

  it('updates an explicitly non-default value back to the default', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.loginPolicy]: { policy: { defaultRedirectUri: 'https://app.localhost/' } },
    });
    expect(await client(transport).updateLoginPolicy({ defaultRedirectUri: '' })).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  });
});

describe('ZitadelClient P1 additions: OIDC settings', () => {
  const settings = {
    accessTokenLifetime: '43200s',
    idTokenLifetime: '43200s',
    refreshTokenIdleExpiration: '1296000s',
    refreshTokenExpiration: '7776000s',
    details: { sequence: '2' },
  };

  it('getOidcSettings GETs the settings object', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.oidcSettings]: { settings } });
    expect(await client(transport).getOidcSettings()).toEqual(settings);
    expect(calls).toEqual([
      { method: 'GET', path: '/admin/v1/settings/oidc', body: undefined, headers: undefined },
    ]);
  });

  it('updateOidcSettings PUTs the new access-token lifetime and keeps the other lifetimes', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.oidcSettings]: { settings } });
    expect(await client(transport).updateOidcSettings({ accessTokenLifetime: '900s' })).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
    expect(calls[1]?.path).toBe('/admin/v1/settings/oidc');
    expect(calls[1]?.body).toEqual({
      accessTokenLifetime: '900s',
      idTokenLifetime: '43200s',
      refreshTokenIdleExpiration: '1296000s',
      refreshTokenExpiration: '7776000s',
    });
  });

  it('updateOidcSettings skips the write when the lifetime is already 900s', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.oidcSettings]: { settings: { ...settings, accessTokenLifetime: '900s' } },
    });
    expect(await client(transport).updateOidcSettings({ accessTokenLifetime: '900s' })).toBe(false);
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });
});

describe('ZitadelClient P1 additions: personal access tokens', () => {
  it('addPat POSTs the expiry and returns tokenId and token', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.pats('u1')]: { tokenId: 't1', token: 'PAT-VALUE' },
    });
    const pat = await client(transport).addPat('u1', '2030-01-01T00:00:00Z');
    expect(pat).toEqual({ tokenId: 't1', token: 'PAT-VALUE' });
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/management/v1/users/u1/pats',
        body: { expirationDate: '2030-01-01T00:00:00Z' },
        headers: undefined,
      },
    ]);
  });

  it('addPat and listPats send the org header only when an org id is given', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.pats('u1')]: { tokenId: 't1', token: 'x' },
      [ENDPOINTS.searchPats('u1')]: {
        result: [{ id: 't1', expirationDate: '2030-01-01T00:00:00Z' }, { id: 't2' }],
      },
    });
    const c = client(transport);
    await c.addPat('u1', '2030-01-01T00:00:00Z', 'org1');
    const pats = await c.listPats('u1', 'org1');
    expect(calls[0]?.headers).toEqual({ 'x-zitadel-orgid': 'org1' });
    expect(calls[1]).toEqual({
      method: 'POST',
      path: '/management/v1/users/u1/pats/_search',
      body: {},
      headers: { 'x-zitadel-orgid': 'org1' },
    });
    expect(pats).toEqual([{ id: 't1', expirationDate: '2030-01-01T00:00:00Z' }, { id: 't2' }]);
    await c.listPats('u1');
    expect(calls[2]?.headers).toBeUndefined();
  });

  it('listPats returns an empty list when ZITADEL omits the result', async () => {
    expect(await client(recording({}).transport).listPats('u1')).toEqual([]);
  });
});

describe('ZitadelClient P1 additions: Actions v2', () => {
  const targetSpec = {
    name: 'bos-user-sync',
    endpoint: 'http://host.docker.internal:3001/v1/hooks/zitadel',
    timeout: '10s',
    restAsync: {},
  } as const;

  it('createTarget POSTs the spec and returns id and signingKey', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.targets]: { id: 'tg1', creationDate: '2026-11-08T00:00:00Z', signingKey: 'KEY' },
    });
    expect(await client(transport).createTarget(targetSpec)).toEqual({
      id: 'tg1',
      signingKey: 'KEY',
    });
    expect(calls).toEqual([
      { method: 'POST', path: '/v2/actions/targets', body: targetSpec, headers: undefined },
    ]);
  });

  it('createTarget rejects an answer without a signing key', async () => {
    const { transport } = recording({ [ENDPOINTS.targets]: { id: 'tg1' } });
    await expect(client(transport).createTarget(targetSpec)).rejects.toThrow(/CreateTarget/);
  });

  it('listTargets POSTs an empty search and returns id, name and endpoint', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.searchTargets]: {
        targets: [{ id: 'tg1', name: 'bos-user-sync', endpoint: 'http://x', timeout: '10s' }],
      },
    });
    expect(await client(transport).listTargets()).toEqual([
      { id: 'tg1', name: 'bos-user-sync', endpoint: 'http://x' },
    ]);
    expect(calls).toEqual([
      { method: 'POST', path: '/v2/actions/targets/search', body: {}, headers: undefined },
    ]);
    expect(await client(recording({}).transport).listTargets()).toEqual([]);
  });

  it('setExecution PUTs the condition and target ids', async () => {
    const { transport, calls } = recording({});
    await client(transport).setExecution({ event: { group: 'user' } }, ['tg1']);
    expect(calls).toEqual([
      {
        method: 'PUT',
        path: '/v2/actions/executions',
        body: { condition: { event: { group: 'user' } }, targets: ['tg1'] },
        headers: undefined,
      },
    ]);
  });

  it('setUserEventExecution stops at the first accepted shape', async () => {
    const { transport, calls } = recording({});
    expect(await client(transport).setUserEventExecution('tg1')).toEqual({
      event: { group: 'user' },
    });
    expect(calls).toHaveLength(1);
  });

  it('setUserEventExecution falls back in order: group -> event -> all', async () => {
    const reject = (call: Call): unknown => {
      const condition = (call.body as { condition: { event: Record<string, unknown> } }).condition;
      return 'group' in condition.event
        ? zitadelError(call.path, 400, 'invalid_argument unknown condition')
        : {};
    };
    const second = recording({ [ENDPOINTS.executions]: reject });
    expect(await client(second.transport).setUserEventExecution('tg1')).toEqual({
      event: { event: 'user.human.added' },
    });
    expect(second.calls.map((c) => (c.body as { condition: unknown }).condition)).toEqual([
      { event: { group: 'user' } },
      { event: { event: 'user.human.added' } },
    ]);
    expect(second.calls.every((c) => (c.body as { targets: string[] }).targets[0] === 'tg1')).toBe(
      true,
    );

    const third = recording({
      [ENDPOINTS.executions]: (call: Call) => {
        const event = (call.body as { condition: { event: Record<string, unknown> } }).condition
          .event;
        return 'all' in event ? {} : zitadelError(call.path, 400, 'invalid_argument');
      },
    });
    expect(await client(third.transport).setUserEventExecution('tg1')).toEqual({
      event: { all: true },
    });
    expect(third.calls).toHaveLength(3);
  });

  it('setUserEventExecution throws a summary when every shape is rejected', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.executions]: (call: Call) => zitadelError(call.path, 400, 'invalid_argument'),
    });
    await expect(client(transport).setUserEventExecution('tg1')).rejects.toThrow(
      /rejected every user-event condition shape/,
    );
    expect(calls).toHaveLength(3);
  });

  it('setUserEventExecution does not try other shapes after a 403', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.executions]: (call: Call) => zitadelError(call.path, 403, 'permission_denied'),
    });
    await expect(client(transport).setUserEventExecution('tg1')).rejects.toThrow(/403/);
    expect(calls).toHaveLength(1);
  });
});

describe('ZitadelClient P1 additions: deactivateUser', () => {
  it('POSTs to the deactivate path and reports true', async () => {
    const { transport, calls } = recording({});
    expect(await client(transport).deactivateUser('u1')).toBe(true);
    expect(calls).toEqual([
      { method: 'POST', path: '/v2/users/u1/deactivate', body: {}, headers: undefined },
    ]);
  });

  it('treats "already deactivated" as success and rethrows other errors', async () => {
    const path = ENDPOINTS.deactivateUser('u1');
    const already = recording({
      [path]: zitadelError(path, 400, 'FAILED_PRECONDITION User already deactivated'),
    });
    expect(await client(already.transport).deactivateUser('u1')).toBe(false);

    const missing = recording({ [path]: zitadelError(path, 404, 'not_found User not found') });
    await expect(client(missing.transport).deactivateUser('u1')).rejects.toThrow(/404/);
  });
});

describe('ensureInstancePasswordReset', () => {
  it('enables reset and hides unknown users without changing registration or MFA', async () => {
    const policy = {
      allowUsernamePassword: true,
      allowRegister: true,
      forceMfa: true,
      hidePasswordReset: true,
    };
    const { transport, calls } = recording({ [ENDPOINTS.instanceLoginPolicy]: { policy } });
    expect(await client(transport).ensureInstancePasswordReset()).toBe(true);
    expect(calls.map(({ method }) => method)).toEqual(['GET', 'PUT']);
    expect(calls[1]?.body).toEqual({
      ...policy,
      hidePasswordReset: false,
      ignoreUnknownUsernames: true,
    });
  });

  it('keeps a correctly configured policy as-is', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.instanceLoginPolicy]: { policy: { ignoreUnknownUsernames: true } },
    });
    expect(await client(transport).ensureInstancePasswordReset()).toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(['GET']);
  });
});

describe('ensureSmtp', () => {
  const mailpit = {
    description: 'bos-dev-mailpit',
    host: 'mailpit:1025',
    senderAddress: 'noreply@bos.test',
    senderName: 'Business OS (dev)',
  };
  const activation = ENDPOINTS.activateEmailProvider('provider');
  const provider = { id: 'provider', description: mailpit.description };

  it('creates and activates the Mailpit provider', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.addEmailProviderSmtp]: { id: provider.id },
    });
    expect(await client(transport).ensureSmtp(mailpit)).toBe(true);
    expect(calls.map(({ path }) => path)).toEqual([
      ENDPOINTS.listEmailProviders,
      ENDPOINTS.addEmailProviderSmtp,
      activation,
    ]);
    expect(calls[1]?.body).toMatchObject({ ...mailpit, tls: false, none: {} });
  });

  it('retries activation if the provider was created but is inactive', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: {
        result: [{ ...provider, state: 'EMAIL_PROVIDER_INACTIVE' }],
      },
    });
    expect(await client(transport).ensureSmtp(mailpit)).toBe(true);
    expect(calls.map(({ path }) => path)).toEqual([ENDPOINTS.listEmailProviders, activation]);
  });

  it('does not displace another active provider', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: {
        result: [
          { ...provider, state: 'EMAIL_PROVIDER_INACTIVE' },
          { id: 'production', description: 'production mail', state: 'EMAIL_PROVIDER_ACTIVE' },
        ],
      },
    });
    expect(await client(transport).ensureSmtp(mailpit)).toBe(false);
    expect(calls.map(({ path }) => path)).toEqual([ENDPOINTS.listEmailProviders]);
  });

  it('leaves an active provider alone', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: {
        result: [{ ...provider, state: 'EMAIL_PROVIDER_ACTIVE' }],
      },
    });
    expect(await client(transport).ensureSmtp(mailpit)).toBe(false);
    expect(calls.map(({ path }) => path)).toEqual([ENDPOINTS.listEmailProviders]);
  });

  describe('past the first page of providers (PROD-U32)', () => {
    const offsetOf = (call: { body: unknown }): number =>
      Number((call.body as { query?: { offset?: number } }).query?.offset ?? 0);
    const retired = Array.from({ length: 100 }, (_, i) => ({
      id: `old-${i}`,
      description: 'retired',
      state: 'EMAIL_PROVIDER_INACTIVE',
    }));
    const twoPages = (second: unknown[]) =>
      recording({
        [ENDPOINTS.addEmailProviderSmtp]: { id: 'duplicate' },
        [ENDPOINTS.listEmailProviders]: (call: { body: unknown }) => ({
          details: { totalResult: String(retired.length + second.length) },
          result: offsetOf(call) === 0 ? retired : second,
        }),
      });

    it('does not displace an active provider on page 2', async () => {
      const { transport, calls } = twoPages([
        { id: 'production', description: 'production mail', state: 'EMAIL_PROVIDER_ACTIVE' },
      ]);
      expect(await client(transport).ensureSmtp(mailpit)).toBe(false);
      expect(calls.map(({ path }) => path)).toEqual([
        ENDPOINTS.listEmailProviders,
        ENDPOINTS.listEmailProviders,
      ]);
    });

    it('activates the Mailpit provider found on page 2 instead of adding a second one', async () => {
      const { transport, calls } = twoPages([{ ...provider, state: 'EMAIL_PROVIDER_INACTIVE' }]);
      expect(await client(transport).ensureSmtp(mailpit)).toBe(true);
      expect(calls.map(({ path }) => path)).toEqual([
        ENDPOINTS.listEmailProviders,
        ENDPOINTS.listEmailProviders,
        activation,
      ]);
    });
  });
});

describe('ensureSmtpSender', () => {
  const live = {
    id: 'live',
    description: 'production mail',
    state: 'EMAIL_PROVIDER_ACTIVE',
    smtp: {
      senderAddress: 'old@techrida.com',
      senderName: 'Old name',
      tls: true,
      host: 'smtp.example.com:465',
      user: 'mailer',
      replyToAddress: 'help@techrida.com',
      plain: {},
    },
  };
  const wanted = { senderAddress: 'no-reply@techrida.com', senderName: 'Business OS' };
  const update = ENDPOINTS.updateEmailProviderSmtp('live');

  it('rewrites the sender of the active SMTP provider and keeps everything else, with no password', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: {
        result: [{ id: 'old', description: 'other', state: 'EMAIL_PROVIDER_INACTIVE' }, live],
      },
    });
    expect(await client(transport).ensureSmtpSender(wanted)).toBe('updated');
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST ${ENDPOINTS.listEmailProviders}`,
      `PUT ${update}`,
    ]);
    expect(calls[1]?.body).toEqual({
      id: 'live',
      description: 'production mail',
      senderAddress: 'no-reply@techrida.com',
      senderName: 'Business OS',
      tls: true,
      host: 'smtp.example.com:465',
      user: 'mailer',
      replyToAddress: 'help@techrida.com',
      plain: {},
    });
    expect(JSON.stringify(calls[1]?.body)).not.toContain('password');
  });

  it('writes nothing when the sender already matches', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: {
        result: [{ ...live, smtp: { ...live.smtp, ...wanted } }],
      },
    });
    expect(await client(transport).ensureSmtpSender(wanted)).toBe('unchanged');
    expect(calls.map(({ method }) => method)).toEqual(['POST']);
  });

  it('keeps the current value of a field it is not given', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: { result: [live] },
    });
    expect(
      await client(transport).ensureSmtpSender({ senderAddress: 'no-reply@techrida.com' }),
    ).toBe('updated');
    expect(calls[1]?.body).toMatchObject({
      senderAddress: 'no-reply@techrida.com',
      senderName: 'Old name',
    });
  });

  it('writes nothing without an active SMTP provider', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: {
        result: [{ ...live, state: 'EMAIL_PROVIDER_INACTIVE' }],
      },
    });
    expect(await client(transport).ensureSmtpSender(wanted)).toBe('no-active-smtp');
    expect(calls).toHaveLength(1);
  });

  it('writes nothing when the result would have an empty sender name, which ZITADEL refuses', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: {
        result: [{ ...live, smtp: { ...live.smtp, senderName: '' } }],
      },
    });
    expect(
      await client(transport).ensureSmtpSender({ senderAddress: 'no-reply@techrida.com' }),
    ).toBe('missing-sender');
    expect(calls).toHaveLength(1);
  });

  it('writes nothing when the auth type is not one it knows', async () => {
    const { plain: _plain, ...smtp } = live.smtp;
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: { result: [{ ...live, smtp: { ...smtp, future: {} } }] },
    });
    expect(await client(transport).ensureSmtpSender(wanted)).toBe('unsupported-auth');
    expect(calls).toHaveLength(1);
  });

  it('writes nothing when two providers claim to be active', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: { result: [live, { ...live, id: 'second' }] },
    });
    await expect(client(transport).ensureSmtpSender(wanted)).rejects.toThrow(/2 active/);
    expect(calls).toHaveLength(1);
  });

  describe('past the first page of providers', () => {
    const offsetOf = (call: { body: unknown }): number =>
      Number((call.body as { query?: { offset?: number } }).query?.offset ?? 0);
    const inactive = Array.from({ length: 100 }, (_, i) => ({
      id: `old-${i}`,
      description: 'retired',
      state: 'EMAIL_PROVIDER_INACTIVE',
    }));
    const twoPages = (first: unknown[], second: unknown[]) => {
      const details = { totalResult: String(first.length + second.length) };
      return recording({
        [ENDPOINTS.listEmailProviders]: (call: { body: unknown }) => ({
          details,
          result: offsetOf(call) === 0 ? first : second,
        }),
      });
    };

    it('finds the active provider on page 2 and rewrites its sender', async () => {
      const { transport, calls } = twoPages(inactive, [live]);
      expect(await client(transport).ensureSmtpSender(wanted)).toBe('updated');
      expect(calls.map(({ method, path, body }) => [method, path, body])).toEqual([
        ['POST', ENDPOINTS.listEmailProviders, { query: { offset: 0, limit: 100 } }],
        ['POST', ENDPOINTS.listEmailProviders, { query: { offset: 100, limit: 100 } }],
        ['PUT', update, expect.objectContaining({ id: 'live', ...wanted })],
      ]);
    });

    it('writes nothing when two active providers sit on different pages', async () => {
      const { transport, calls } = twoPages(
        [...inactive.slice(1), live],
        [{ ...live, id: 'second' }],
      );
      await expect(client(transport).ensureSmtpSender(wanted)).rejects.toThrow(/2 active/);
      expect(calls.map(({ method }) => method)).not.toContain('PUT');
    });
  });

  it('leaves a provider with OAuth sign-in alone', async () => {
    const { plain: _plain, ...smtp } = live.smtp;
    const { transport, calls } = recording({
      [ENDPOINTS.listEmailProviders]: {
        result: [{ ...live, smtp: { ...smtp, xoauth2: { tokenEndpoint: 'https://t' } } }],
      },
    });
    expect(await client(transport).ensureSmtpSender(wanted)).toBe('unsupported-auth');
    expect(calls).toHaveLength(1);
  });
});

describe('createFetchTransport', () => {
  it('uses GET without a body and PUT with a JSON body for the REST endpoints', async () => {
    const seen: { method: string | undefined; body: unknown; org: string | undefined }[] = [];
    const fetchImpl: typeof fetch = (_input, init) => {
      const headers = init?.headers as Record<string, string>;
      seen.push({ method: init?.method, body: init?.body, org: headers['x-zitadel-orgid'] });
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    };
    const transport = createFetchTransport('https://auth.localhost', 'PAT', fetchImpl);
    await transport.get('/a', { 'x-zitadel-orgid': 'o1' });
    await transport.put('/b', { x: 1 });
    expect(seen[0]).toEqual({ method: 'GET', body: undefined, org: 'o1' });
    expect(seen[1]).toMatchObject({ method: 'PUT', body: '{"x":1}' });
  });

  it('sends GET without a body and PUT with a JSON body, both with the bearer token', async () => {
    const seen: { method: string | undefined; body: unknown; auth: string | undefined }[] = [];
    const fetchImpl: typeof fetch = (_input, init) => {
      seen.push({
        method: init?.method,
        body: init?.body,
        auth: (init?.headers as Record<string, string> | undefined)?.['authorization'],
      });
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    };
    const transport = createFetchTransport('https://auth.localhost', 'PAT', fetchImpl);
    expect(await transport.get('/admin/v1/policies/login')).toEqual({ ok: true });
    await transport.put('/admin/v1/policies/login', { forceMfa: true }, { 'x-zitadel-orgid': 'o' });
    expect(seen).toEqual([
      { method: 'GET', body: undefined, auth: 'Bearer PAT' },
      { method: 'PUT', body: '{"forceMfa":true}', auth: 'Bearer PAT' },
    ]);
  });

  it('sends Connect JSON with the bearer token and keeps the token out of errors', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetchImpl: typeof fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seen = { url, init: init ?? {} };
      return Promise.resolve(
        new Response(JSON.stringify({ code: 'permission_denied', message: 'nope' }), {
          status: 403,
        }),
      );
    };
    const transport = createFetchTransport('https://auth.localhost/', 'SECRET-PAT', fetchImpl);
    const error = await transport.post('/x.Y/Z', { a: 1 }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ZitadelError);
    expect((error as ZitadelError).message).toContain('permission_denied');
    expect((error as ZitadelError).message).not.toContain('SECRET-PAT');
    expect(seen?.url).toBe('https://auth.localhost/x.Y/Z');
    const headers = seen?.init.headers as Record<string, string>;
    expect(headers['connect-protocol-version']).toBe('1');
    expect(headers['authorization']).toBe('Bearer SECRET-PAT');
  });
});

describe('createInternalHttpTransport (internal address, public Host header)', () => {
  interface Seen {
    method: string | undefined;
    url: string | undefined;
    headers: IncomingHttpHeaders;
    body: string;
  }
  const withServer = async (
    status: number,
    reply: string,
    run: (url: string, seen: Seen[]) => Promise<void>,
  ): Promise<void> => {
    const seen: Seen[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, headers: req.headers, body });
        res.writeHead(status, { 'content-type': 'application/json' }).end(reply);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await run(`http://127.0.0.1:${port}`, seen);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };

  it('sends the public Host, X-Forwarded-Proto https and the bearer PAT on the wire', async () => {
    await withServer(200, '{"ok":true}', async (url, seen) => {
      const transport = createInternalHttpTransport(url, 'pat-value', 'auth.bos.techrida.com');
      await expect(
        transport.post('/x/y', { a: 1 }, { 'x-zitadel-orgid': 'org-1' }),
      ).resolves.toEqual({
        ok: true,
      });
      await transport.get('/g');
      await transport.del?.('/d');
      expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['POST /x/y', 'GET /g', 'DELETE /d']);
      for (const s of seen) {
        expect(s.headers.host).toBe('auth.bos.techrida.com');
        expect(s.headers['x-forwarded-proto']).toBe('https');
        expect(s.headers.authorization).toBe('Bearer pat-value');
      }
      expect(seen[0]?.headers['x-zitadel-orgid']).toBe('org-1');
      expect(seen[0]?.body).toBe('{"a":1}');
      expect(seen[1]?.body).toBe('');
    });
  });

  it('uploads a file as multipart/form-data in the field "file", with the public Host and PAT', async () => {
    await withServer(200, '', async (url, seen) => {
      const transport = createInternalHttpTransport(url, 'pat-value', 'auth.bos.techrida.com');
      const bytes = new TextEncoder().encode('PNGDATA');
      await expect(
        transport.upload?.('/assets/v1/instance/policy/label/logo', {
          name: 'logo.png',
          contentType: 'image/png',
          bytes,
        }),
      ).resolves.toEqual({});
      const [request] = seen;
      expect(request?.method).toBe('POST');
      expect(request?.headers.host).toBe('auth.bos.techrida.com');
      expect(request?.headers.authorization).toBe('Bearer pat-value');
      const form = await new Response(request?.body, {
        headers: { 'content-type': String(request?.headers['content-type']) },
      }).formData();
      const file = form.get('file') as File;
      expect(file.name).toBe('logo.png');
      expect(file.type).toBe('image/png');
      expect(await file.text()).toBe('PNGDATA');
    });
  });

  it('turns a non-2xx answer into a ZitadelError without the PAT', async () => {
    await withServer(403, '{"code":"permission_denied","message":"nope"}', async (url) => {
      const transport = createInternalHttpTransport(url, 'pat-value', 'auth.bos.techrida.com');
      const error: unknown = await transport.post('/p', {}).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ZitadelError);
      expect((error as ZitadelError).status).toBe(403);
      expect((error as ZitadelError).detail).toBe('permission_denied nope');
      expect(String(error)).not.toContain('pat-value');
    });
  });

  it('removePat sends DELETE to the PAT path with the org header', async () => {
    await withServer(200, '{}', async (url, seen) => {
      const client = new ZitadelClient({
        transport: createInternalHttpTransport(url, 'pat-value', 'auth.bos.techrida.com'),
        baseUrl: 'https://auth.bos.techrida.com',
      });
      await client.removePat('user-1', 'tok-2', 'org-3');
      expect(seen[0]?.method).toBe('DELETE');
      expect(seen[0]?.url).toBe(ENDPOINTS.pat('user-1', 'tok-2'));
      expect(seen[0]?.headers['x-zitadel-orgid']).toBe('org-3');
    });
  });
});

describe('whoAmI', () => {
  it("reads the token's own user, kind and org from auth v1 GetMyUser", async () => {
    const { transport, calls } = recording({
      '/auth/v1/users/me': {
        user: {
          id: 'sa1',
          state: 'USER_STATE_ACTIVE',
          preferredLoginName: 'bos-bootstrap-sa',
          details: { resourceOwner: 'staff-org' },
          machine: { name: 'bootstrap' },
        },
      },
    });
    const c = client(transport) as unknown as Record<string, () => Promise<unknown>>;
    expect(c['whoAmI']).toBeTypeOf('function');
    expect(await c['whoAmI']!.call(c)).toEqual({
      id: 'sa1',
      preferredLoginName: 'bos-bootstrap-sa',
      hasSecret: false,
      kind: 'machine',
      state: 'USER_STATE_ACTIVE',
      orgId: 'staff-org',
    });
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/auth/v1/users/me' });
  });
});

describe('listIamMembers', () => {
  it('lists every instance member with its roles (admin v1 ListIAMMembers)', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listIamMembers]: {
        result: [{ userId: 'u1', roles: ['IAM_OWNER'] }, { userId: 'u2' }],
      },
    });
    const c = client(transport) as unknown as Record<string, () => Promise<unknown>>;
    expect(c['listIamMembers']).toBeTypeOf('function');
    expect(await c['listIamMembers']!.call(c)).toEqual([
      { userId: 'u1', roles: ['IAM_OWNER'] },
      { userId: 'u2', roles: [] },
    ]);
    expect(calls[0]).toMatchObject({ method: 'POST', path: ENDPOINTS.listIamMembers });
  });
});

describe('complete inventories (every page, or refuse)', () => {
  const offsetOf = (call: { body: unknown }): number =>
    Number((call.body as { query?: { offset?: number } }).query?.offset ?? 0);
  const members = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({ userId: `u${from + i}`, roles: ['IAM_ORG_MANAGER'] }));

  it('lists IAM members past the first page and finds an owner on page 2', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listIamMembers]: (call: { body: unknown }) =>
        offsetOf(call) === 0
          ? { details: { totalResult: '101' }, result: members(0, 100) }
          : {
              details: { totalResult: '101' },
              result: [{ userId: 'owner-p2', roles: ['IAM_OWNER'] }],
            },
    });
    const all = await client(transport).listIamMembers();
    expect(all).toHaveLength(101);
    expect(all).toContainEqual({ userId: 'owner-p2', roles: ['IAM_OWNER'] });
    expect(calls.map((c) => c.body)).toEqual([
      { query: { offset: 0, limit: 100 } },
      { query: { offset: 100, limit: 100 } },
    ]);
  });

  it('refuses an IAM member list it cannot prove complete', async () => {
    const fullPageNoTotal = recording({
      [ENDPOINTS.listIamMembers]: { result: members(0, 100) },
    });
    await expect(client(fullPageNoTotal.transport).listIamMembers()).rejects.toThrow(/incomplete/);
    const shortOfTotal = recording({
      [ENDPOINTS.listIamMembers]: (call: { body: unknown }) =>
        offsetOf(call) === 0
          ? { details: { totalResult: '5' }, result: members(0, 2) }
          : { details: { totalResult: '5' } },
    });
    await expect(client(shortOfTotal.transport).listIamMembers()).rejects.toThrow(/incomplete/);
  });

  it('lists every PAT of a user, including one on page 2', async () => {
    const pats = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `t${from + i}` }));
    const { transport, calls } = recording({
      [ENDPOINTS.searchPats('u1')]: (call: { body: unknown }) =>
        offsetOf(call) === 0
          ? { details: { totalResult: '101' }, result: pats(0, 100) }
          : { details: { totalResult: '101' }, result: [{ id: 'old-on-page-2' }] },
    });
    const c = client(transport) as unknown as Record<string, (...a: string[]) => Promise<unknown>>;
    expect(c['listAllPats']).toBeTypeOf('function');
    const all = (await c['listAllPats']!.call(c, 'u1', 'org1')) as { id: string }[];
    expect(all.map((p) => p.id)).toContain('old-on-page-2');
    expect(all).toHaveLength(101);
    expect(calls[1]).toMatchObject({
      body: { query: { offset: 100, limit: 100 } },
      headers: { 'x-zitadel-orgid': 'org1' },
    });
  });

  const pats = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `t${from + i}` }));
  /** Page one: 100 items and a total of 101. Page two: whatever `second` answers. */
  const twoPages = (path: string, first: unknown[], second: unknown) =>
    recording({
      [path]: (call: { body: unknown }) =>
        offsetOf(call) === 0 ? { details: { totalResult: '101' }, result: first } : second,
    }).transport;

  it('refuses a list whose later page drops or changes the total an earlier page reported', async () => {
    for (const second of [{}, { result: [] }, { details: { totalResult: '100' }, result: [] }]) {
      await expect(
        client(twoPages(ENDPOINTS.listIamMembers, members(0, 100), second)).listIamMembers(),
      ).rejects.toThrow(/incomplete/);
      await expect(
        client(twoPages(ENDPOINTS.searchPats('u1'), pats(0, 100), second)).listAllPats('u1'),
      ).rejects.toThrow(/incomplete/);
    }
  });

  it('accepts a complete list whose last page omits the total an earlier page reported, and an empty list', async () => {
    const lastMember = { result: [{ userId: 'u100', roles: ['IAM_OWNER'] }] };
    expect(
      await client(
        twoPages(ENDPOINTS.listIamMembers, members(0, 100), lastMember),
      ).listIamMembers(),
    ).toHaveLength(101);
    const all = await client(
      twoPages(ENDPOINTS.searchPats('u1'), pats(0, 100), { result: [{ id: 't100' }] }),
    ).listAllPats('u1');
    expect(all.map((p) => p.id)).toContain('t100');
    expect(all).toHaveLength(101);
    for (const totalResult of ['0', 0]) {
      const empty = recording({
        [ENDPOINTS.listIamMembers]: { details: { totalResult }, result: [] },
      });
      expect(await client(empty.transport).listIamMembers()).toEqual([]);
    }
  });

  it('refuses a list in which the same item appears twice to make up the total', async () => {
    await expect(
      client(
        twoPages(ENDPOINTS.listIamMembers, members(0, 100), {
          details: { totalResult: '101' },
          result: [{ userId: 'u0', roles: ['IAM_OWNER'] }],
        }),
      ).listIamMembers(),
    ).rejects.toThrow(/duplicate/);
    await expect(
      client(
        twoPages(ENDPOINTS.searchPats('u1'), pats(0, 100), {
          details: { totalResult: '101' },
          result: [{ id: 't0' }],
        }),
      ).listAllPats('u1'),
    ).rejects.toThrow(/duplicate/);
  });
});

describe('findUser', () => {
  it('reports the kind, state and email ListUsers returns', async () => {
    const { transport } = recording({
      [ENDPOINTS.listUsers]: {
        result: [
          {
            userId: 'u1',
            preferredLoginName: 'kuu@techrida.com',
            state: 'USER_STATE_INACTIVE',
            human: { email: { email: 'Kuu@Techrida.com' } },
          },
        ],
      },
    });
    expect(await client(transport).findUser('staff-org', 'kuu@techrida.com')).toEqual({
      id: 'u1',
      preferredLoginName: 'kuu@techrida.com',
      hasSecret: false,
      kind: 'human',
      state: 'USER_STATE_INACTIVE',
      email: 'Kuu@Techrida.com',
    });
  });

  it('reports a verified email only when ListUsers says so', async () => {
    const listed = (email: object) =>
      recording({
        [ENDPOINTS.listUsers]: { result: [{ userId: 'u1', human: { email } }] },
      });
    const verified = listed({ email: 'kuu@techrida.com', isVerified: true });
    expect(
      (await client(verified.transport).findUser('staff-org', 'kuu@techrida.com'))?.emailVerified,
    ).toBe(true);
    const unverified = listed({ email: 'kuu@techrida.com' });
    expect(
      await client(unverified.transport).findUser('staff-org', 'kuu@techrida.com'),
    ).not.toHaveProperty('emailVerified');
  });

  it('looks a user up by id with inUserIdsQuery', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.listUsers]: {
        result: [{ userId: 'u7', state: 'USER_STATE_INACTIVE', human: {} }],
      },
    });
    expect(await client(transport).findUserById('u7')).toEqual(
      expect.objectContaining({ id: 'u7', kind: 'human', state: 'USER_STATE_INACTIVE' }),
    );
    expect(calls[0]?.body).toEqual({ queries: [{ inUserIdsQuery: { userIds: ['u7'] } }] });
  });

  it('marks a machine user and leaves out what ListUsers did not send', async () => {
    const { transport } = recording({
      [ENDPOINTS.listUsers]: { result: [{ userId: 'm1', machine: { hasSecret: true } }] },
    });
    expect(await client(transport).findUser('staff-org', 'bos-provisioner')).toEqual({
      id: 'm1',
      preferredLoginName: '',
      hasSecret: true,
      kind: 'machine',
    });
  });
});

/**
 * The admin v1 message-text endpoints as ZITADEL v4.20.1 behaves: GET custom returns the stored text, or the
 * built-in one (with isDefault) when none is stored; a PUT stores exactly the seven fields it is sent, so a field
 * sent empty is removed. Built-in texts have no footer, as in internal/notification/static/i18n/*.yaml.
 */
function messageTextZitadel(languages: string[]) {
  const builtIn = (type: string, language: string): Omit<MessageText, 'footerText'> => ({
    title: `${type} title ${language}`,
    preHeader: `${type} preheader ${language}`,
    subject: `${type} subject ${language}`,
    greeting: `Hello {{.DisplayName}} ${language},`,
    text: `${type} text (Code {{.Code}}) for {{.ApplicationName}} ${language}`,
    buttonText: `${type} button ${language}`,
  });
  const stored = new Map<string, Partial<MessageText>>();
  const puts: string[] = [];
  const route = (path: string): { kind: 'default' | 'custom'; type: string; language: string } => {
    const match = /^\/admin\/v1\/text\/(default\/)?message\/([a-z_]+)\/([a-z]+)$/.exec(path);
    if (!match?.[2] || !match[3]) throw new Error(`unexpected path ${path}`);
    return { kind: match[1] ? 'default' : 'custom', type: match[2], language: match[3] };
  };
  const transport: Transport = {
    post: (path) => Promise.reject(new Error(`unexpected POST ${path}`)),
    get: (path) => {
      if (path === ENDPOINTS.languages) return Promise.resolve({ languages });
      const { kind, type, language } = route(path);
      const custom = stored.get(`${type}/${language}`);
      if (kind === 'custom' && custom)
        return Promise.resolve({ customText: { details: {}, ...custom } });
      return Promise.resolve({
        customText: {
          details: {},
          ...builtIn(type, language),
          ...(kind === 'custom' && { isDefault: true }),
        },
      });
    },
    put: (path, body) => {
      const { kind, type, language } = route(path);
      if (kind !== 'custom') return Promise.reject(new Error(`unexpected PUT ${path}`));
      const sent = body as Partial<MessageText>;
      const next: Partial<MessageText> = {};
      for (const field of MESSAGE_TEXT_FIELDS) if (sent[field]) next[field] = sent[field];
      stored.set(`${type}/${language}`, next);
      puts.push(`${type}/${language}`);
      return Promise.resolve({ details: {} });
    },
  };
  return { transport, stored, puts, builtIn };
}

describe('ensureMessageTexts', () => {
  const pairs = (languages: string[]): string[] =>
    languages.flatMap((language) => MESSAGE_TEXT_TYPES.map((type) => `${type}/${language}`));

  it('writes the Business OS text of every message in every language, with no "ZITADEL" in it', async () => {
    const zitadel = messageTextZitadel(['en', 'de']);
    const written = await client(zitadel.transport).ensureMessageTexts();

    expect(written).toEqual(pairs(['en', 'de']));
    for (const language of ['en', 'de']) {
      for (const type of MESSAGE_TEXT_TYPES) {
        const stored = zitadel.stored.get(`${type}/${language}`);
        expect(stored).toEqual(BOS_MESSAGE_TEXTS[type]);
        expect(JSON.stringify(stored)).not.toMatch(/zitadel|ApplicationName/i);
      }
    }
  });

  it('upgrades what v0.5.2 stored (built-in text plus the "Business OS" fill) to the Business OS text', async () => {
    const zitadel = messageTextZitadel(['en', 'de']);
    for (const language of ['en', 'de']) {
      for (const type of MESSAGE_TEXT_TYPES) {
        zitadel.stored.set(`${type}/${language}`, {
          ...zitadel.builtIn(type, language),
          footerText: MESSAGE_FOOTER,
        });
      }
    }
    expect(await client(zitadel.transport).ensureMessageTexts()).toEqual(pairs(['en', 'de']));
    expect(zitadel.stored.get('invite_user/de')).toEqual(BOS_MESSAGE_TEXTS.invite_user);
    expect(zitadel.stored.get('passwordreset/en')).toEqual(BOS_MESSAGE_TEXTS.passwordreset);
  });

  it('rewrites what v0.5.3 stored to the current text, keeps an admin edit, and settles', async () => {
    // Literal copies of two v0.5.3 messages, as live instances hold them.
    const v053Init: MessageText = {
      title: 'Set up your Business OS account',
      preHeader: 'Choose a password and sign in for the first time.',
      subject: 'Set up your Business OS account',
      greeting: 'Hello {{.DisplayName}},',
      text:
        'An account has been created for you in Business OS. Your username is {{.PreferredLoginName}}. ' +
        'Click the button below to choose a password and finish setting it up. ' +
        'If the button does not work, use this code: {{.Code}}. ' +
        'If you were not expecting this email, you can ignore it.',
      buttonText: 'Set up my account',
      footerText: 'Sent by Business OS',
    };
    const v053Invite: MessageText = {
      title: 'You are invited to Business OS',
      preHeader: 'Accept your invite, choose a password and sign in.',
      subject: 'You are invited to Business OS',
      greeting: 'Hello {{.DisplayName}},',
      text:
        'You have been invited to join your team on Business OS. ' +
        'Click the button below to accept the invite, choose a password and sign in. ' +
        'If you were not expecting this invite, you can ignore this email.',
      buttonText: 'Accept invite',
      footerText: 'Sent by Business OS',
    };
    const zitadel = messageTextZitadel(['en']);
    zitadel.stored.set('init/en', v053Init);
    zitadel.stored.set('invite_user/en', { ...v053Invite, footerText: 'Techrida' });

    await client(zitadel.transport).ensureMessageTexts();
    expect(zitadel.stored.get('init/en')).toEqual(BOS_MESSAGE_TEXTS.init);
    expect(zitadel.stored.get('init/en')?.text).not.toContain('{{.Code}}');
    expect(zitadel.stored.get('invite_user/en')).toEqual({
      ...BOS_MESSAGE_TEXTS.invite_user,
      footerText: 'Techrida',
    });

    zitadel.puts.length = 0;
    expect(await client(zitadel.transport).ensureMessageTexts()).toEqual([]);
    expect(zitadel.puts).toEqual([]);
  });

  it('rewrites what v0.5.4 and v0.5.5 stored to the text with the link, keeps an admin edit, and settles', async () => {
    // Literal copies of two v0.5.4 messages (v0.5.5 wrote the same), as live instances hold them.
    const v054Reset: MessageText = {
      title: 'Reset your password',
      preHeader: 'Choose a new Business OS password.',
      subject: 'Reset your Business OS password',
      greeting: 'Hello {{.DisplayName}},',
      text:
        'Use the button to choose a new password. ' +
        'Did not ask for this? Ignore this email. Your password stays the same.',
      buttonText: 'Reset password',
      footerText: 'Sent by Business OS',
    };
    const v054Invite: MessageText = {
      title: 'You are invited to Business OS',
      preHeader: 'Accept your invite and choose a password.',
      subject: 'You are invited to Business OS',
      greeting: 'Hello {{.DisplayName}},',
      text:
        'Your team invited you to Business OS. ' +
        'Use the button to accept and choose a password. ' +
        'Not expecting this? You can ignore this email.',
      buttonText: 'Accept invite',
      footerText: 'Sent by Business OS',
    };
    const zitadel = messageTextZitadel(['en']);
    zitadel.stored.set('passwordreset/en', v054Reset);
    zitadel.stored.set('invite_user/en', { ...v054Invite, footerText: 'Techrida' });

    await client(zitadel.transport).ensureMessageTexts();
    expect(zitadel.stored.get('passwordreset/en')).toEqual(BOS_MESSAGE_TEXTS.passwordreset);
    expect(zitadel.stored.get('passwordreset/en')?.text).toContain('{{"{{.URL}}"}}');
    expect(zitadel.stored.get('invite_user/en')).toEqual({
      ...BOS_MESSAGE_TEXTS.invite_user,
      footerText: 'Techrida',
    });

    zitadel.puts.length = 0;
    expect(await client(zitadel.transport).ensureMessageTexts()).toEqual([]);
    expect(zitadel.puts).toEqual([]);
  });

  it('rewrites the texts a new ZITADEL instance stores for itself, and settles', async () => {
    // Literal copies of what a fresh v4.20.8 instance holds (read live), not the built-in texts.
    const freshInit: MessageText = {
      title: 'Zitadel - Initialize User',
      preHeader: 'Initialize User',
      subject: 'Initialize User',
      greeting: 'Hello {{.DisplayName}},',
      text:
        'This user was created in Zitadel. Use the username {{.PreferredLoginName}} to login. ' +
        'Please click the button below to finish the initialization process. (Code {{.Code}}) ' +
        "If you didn't ask for this mail, please ignore it.",
      buttonText: 'Finish initialization',
      footerText: '',
    };
    const freshResetDe: MessageText = {
      title: 'Zitadel - Passwort zurücksetzen',
      preHeader: 'Passwort zurücksetzen',
      subject: 'Passwort zurücksetzen',
      greeting: 'Hallo {{.DisplayName}},',
      text:
        'Wir haben eine Anfrage für das Zurücksetzen deines Passwortes bekommen. Du kannst den untenstehenden ' +
        'Button verwenden, um dein Passwort zurückzusetzen <br>(Code <strong>{{.Code}}</strong>).<br> Falls du ' +
        'dieses Mail nicht angefordert hast, kannst du es ignorieren.',
      buttonText: 'Passwort zurücksetzen',
      footerText: '',
    };
    const zitadel = messageTextZitadel(['en', 'de']);
    zitadel.stored.set('init/en', freshInit);
    zitadel.stored.set('passwordreset/de', freshResetDe);

    await client(zitadel.transport).ensureMessageTexts();
    expect(zitadel.stored.get('init/en')).toEqual(BOS_MESSAGE_TEXTS.init);
    expect(zitadel.stored.get('passwordreset/de')).toEqual(BOS_MESSAGE_TEXTS.passwordreset);

    zitadel.puts.length = 0;
    expect(await client(zitadel.transport).ensureMessageTexts()).toEqual([]);
  });

  it('covers the proto paths, including password_change and invite_user, and leaves verifysmsotp alone', () => {
    expect(MESSAGE_TEXT_TYPES).toEqual([
      'init',
      'passwordreset',
      'verifyemail',
      'verifyphone',
      'verifyemailotp',
      'domainclaimed',
      'passwordless_registration',
      'password_change',
      'invite_user',
    ]);
  });

  it('a second run writes nothing', async () => {
    const zitadel = messageTextZitadel(['en', 'de']);
    await client(zitadel.transport).ensureMessageTexts();
    zitadel.puts.length = 0;
    expect(await client(zitadel.transport).ensureMessageTexts()).toEqual([]);
    expect(zitadel.puts).toEqual([]);
  });

  it('keeps fields an admin changed in the console and replaces the built-in ones around them', async () => {
    const zitadel = messageTextZitadel(['en']);
    zitadel.stored.set('passwordreset/en', {
      ...zitadel.builtIn('passwordreset', 'en'),
      subject: 'Reset your Techrida password',
      footerText: 'Techrida',
    });
    await client(zitadel.transport).ensureMessageTexts();
    expect(zitadel.stored.get('passwordreset/en')).toEqual({
      ...BOS_MESSAGE_TEXTS.passwordreset,
      subject: 'Reset your Techrida password',
      footerText: 'Techrida',
    });
  });

  it('leaves a message alone when an admin changed every field', async () => {
    const zitadel = messageTextZitadel(['en']);
    const custom = Object.fromEntries(
      MESSAGE_TEXT_FIELDS.map((f) => [f, `custom ${f}`]),
    ) as MessageText;
    zitadel.stored.set('init/en', custom);
    const written = await client(zitadel.transport).ensureMessageTexts();
    expect(written).not.toContain('init/en');
    expect(zitadel.stored.get('init/en')).toEqual(custom);
  });
});

describe('createFetchTransport upload', () => {
  it('posts the file as multipart/form-data in the field "file", with the bearer token', async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl: typeof fetch = (input, init) => {
      seen.push({ url: input as string, init });
      return Promise.resolve(new Response('', { status: 200 }));
    };
    const transport = createFetchTransport('https://auth.localhost', 'PAT', fetchImpl);
    await transport.upload?.('/assets/v1/instance/policy/label/logo', EMAIL_LOGO);
    const [call] = seen;
    const headers = call?.init?.headers as Record<string, string>;
    expect(call?.url).toBe('https://auth.localhost/assets/v1/instance/policy/label/logo');
    expect(call?.init?.method).toBe('POST');
    expect(headers['authorization']).toBe('Bearer PAT');
    const form = await new Response(call?.init?.body as BodyInit, {
      headers: { 'content-type': headers['content-type'] ?? '' },
    }).formData();
    const file = form.get('file') as File;
    expect(file.type).toBe('image/png');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array(EMAIL_LOGO.bytes));
  });
});

/** An instance label policy: the active one, the preview being edited, and the calls that changed them. */
function labelPolicyZitadel(preview: Record<string, unknown> = {}) {
  const zitadelDefaults = {
    ...ZITADEL_DEFAULT_LABEL_COLORS,
    primaryColorDark: '#2073c4',
    backgroundColorDark: '#111827',
    warnColorDark: '#ff3b5b',
    fontColorDark: '#ffffff',
    themeMode: 'THEME_MODE_AUTO',
  };
  const state = {
    active: { ...zitadelDefaults } as Record<string, unknown>,
    preview: { ...zitadelDefaults, ...preview } as Record<string, unknown>,
  };
  const writes: string[] = [];
  const puts: unknown[] = [];
  const transport: Transport = {
    get: (path) => {
      if (path === ENDPOINTS.labelPolicyPreview) return Promise.resolve({ policy: state.preview });
      if (path === ENDPOINTS.labelPolicy) return Promise.resolve({ policy: state.active });
      return Promise.reject(new Error(`unexpected GET ${path}`));
    },
    put: (path, body) => {
      if (path !== ENDPOINTS.labelPolicy)
        return Promise.reject(new Error(`unexpected PUT ${path}`));
      writes.push('put');
      puts.push(body);
      state.preview = { ...state.preview, ...(body as Record<string, unknown>) };
      return Promise.resolve({});
    },
    post: (path) => {
      if (path !== ENDPOINTS.activateLabelPolicy)
        return Promise.reject(new Error(`unexpected POST ${path}`));
      writes.push('activate');
      state.active = { ...state.preview };
      return Promise.resolve({});
    },
    upload: (path, file) => {
      if (path !== ENDPOINTS.labelPolicyLogo)
        return Promise.reject(new Error(`unexpected upload ${path}`));
      writes.push(`upload ${file.name}`);
      state.preview = { ...state.preview, logoUrl: 'instance/policy/label/logo-123.png' };
      return Promise.resolve({});
    },
  };
  return { transport, state, writes, puts };
}

describe('ensureLabelPolicy', () => {
  it('on a fresh instance sets the Business OS colours, uploads the logo and activates it', async () => {
    const zitadel = labelPolicyZitadel();
    const changes = await client(zitadel.transport).ensureLabelPolicy(EMAIL_LOGO);
    expect(changes).toEqual([
      'set the email colours',
      'uploaded the email logo',
      'activated the label policy',
    ]);
    expect(zitadel.writes).toEqual(['put', 'upload business-os-email-logo.png', 'activate']);
    expect(zitadel.state.active).toMatchObject({
      ...BOS_LABEL_COLORS,
      logoUrl: 'instance/policy/label/logo-123.png',
    });
    // The fields emails do not read go back as they were: the PUT replaces the whole preview.
    expect(zitadel.puts[0]).toMatchObject({
      primaryColorDark: '#2073c4',
      backgroundColorDark: '#111827',
      hideLoginNameSuffix: false,
      themeMode: 'THEME_MODE_AUTO',
    });
  });

  it('a second run changes nothing', async () => {
    const zitadel = labelPolicyZitadel();
    await client(zitadel.transport).ensureLabelPolicy(EMAIL_LOGO);
    zitadel.writes.length = 0;
    expect(await client(zitadel.transport).ensureLabelPolicy(EMAIL_LOGO)).toEqual([]);
    expect(zitadel.writes).toEqual([]);
  });

  it('keeps a colour and a logo an admin set in the console', async () => {
    const zitadel = labelPolicyZitadel({ primaryColor: '#ff6600', logoUrl: 'instance/custom.png' });
    zitadel.state.active = { ...zitadel.state.preview };
    await client(zitadel.transport).ensureLabelPolicy(EMAIL_LOGO);
    expect(zitadel.writes).toEqual(['put', 'activate']);
    expect(zitadel.state.active).toMatchObject({
      primaryColor: '#ff6600',
      backgroundColor: BOS_LABEL_COLORS.backgroundColor,
      fontColor: BOS_LABEL_COLORS.fontColor,
      logoUrl: 'instance/custom.png',
    });
  });

  it('leaves an admin draft unpublished: a different logo staged after branding means no writes', async () => {
    const zitadel = labelPolicyZitadel();
    await client(zitadel.transport).ensureLabelPolicy(EMAIL_LOGO);
    zitadel.writes.length = 0;
    zitadel.state.preview = {
      ...zitadel.state.preview,
      logoUrl: 'instance/policy/label/logo-draft.png',
    };
    const changes = await client(zitadel.transport).ensureLabelPolicy(EMAIL_LOGO);
    expect(changes).toEqual([
      expect.stringMatching(/left an unpublished label-policy draft alone \(logoUrl\)/),
    ]);
    expect(zitadel.writes).toEqual([]);
  });

  it('does not write on top of a staged console draft (a theme change) on a fresh instance', async () => {
    const zitadel = labelPolicyZitadel({ themeMode: 'THEME_MODE_DARK' });
    const changes = await client(zitadel.transport).ensureLabelPolicy(EMAIL_LOGO);
    expect(changes).toEqual([expect.stringMatching(/draft alone \(themeMode\)/)]);
    expect(zitadel.writes).toEqual([]);
    expect(zitadel.state.active).toMatchObject({ themeMode: 'THEME_MODE_AUTO' });
  });

  it('waits for a lagging preview before it activates, so the new branding is what gets published', async () => {
    const zitadel = labelPolicyZitadel();
    const get = zitadel.transport.get;
    let staleReads = 2;
    let stale: unknown;
    zitadel.transport.get = async (path, headers) => {
      const fresh = await get(path, headers);
      if (path !== ENDPOINTS.labelPolicyPreview) return fresh;
      if (stale === undefined) stale = fresh; // the first read, before any write
      if (zitadel.writes.length > 0 && staleReads-- > 0) return stale;
      return fresh;
    };
    const api = new ZitadelClient({
      transport: zitadel.transport,
      baseUrl: 'https://auth.localhost',
      projectionWaitMs: 5_000,
    });
    expect(await api.ensureLabelPolicy(EMAIL_LOGO)).toContain('activated the label policy');
    expect(zitadel.state.active).toMatchObject({
      ...BOS_LABEL_COLORS,
      logoUrl: 'instance/policy/label/logo-123.png',
    });
  });

  it('leaves a staged logo alone even when the active policy has none: it may be an admin draft', async () => {
    const zitadel = labelPolicyZitadel({ ...BOS_LABEL_COLORS, logoUrl: 'instance/logo.png' });
    const changes = await client(zitadel.transport).ensureLabelPolicy(EMAIL_LOGO);
    expect(changes).toEqual([expect.stringMatching(/draft alone \(.*logoUrl.*\)/)]);
    expect(zitadel.writes).toEqual([]);
  });
});

describe('EMAIL_LOGO', () => {
  it('is a 360x88 PNG within the 512 KB ZITADEL accepts for a label-policy logo', () => {
    const bytes = Buffer.from(EMAIL_LOGO.bytes);
    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([360, 88]);
    expect(bytes.length).toBeLessThan(1 << 19);
  });
});

describe('ensureLoginV2 (instance feature, PROD-U18)', () => {
  const BASE = 'https://auth.example.com/ui/v2/login/';

  it('reads the effective feature and requires Login V2 at the base URI when it is off', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.getInstanceFeatures]: { loginV2: { source: 'SOURCE_SYSTEM' } },
    });
    expect(await client(transport).ensureLoginV2(BASE)).toBe(true);
    expect(calls).toEqual([
      expect.objectContaining({
        method: 'POST',
        path: ENDPOINTS.getInstanceFeatures,
        body: { inheritance: true },
      }),
      expect.objectContaining({
        method: 'POST',
        path: ENDPOINTS.setInstanceFeatures,
        body: { loginV2: { required: true, baseUri: BASE } },
      }),
    ]);
  });

  it('sets the base URI when Login V2 is required elsewhere', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.getInstanceFeatures]: {
        loginV2: { required: true, baseUri: 'https://other.example.com/ui/v2/login/' },
      },
    });
    expect(await client(transport).ensureLoginV2(BASE)).toBe(true);
    expect(calls.map((c) => c.path)).toEqual([
      ENDPOINTS.getInstanceFeatures,
      ENDPOINTS.setInstanceFeatures,
    ]);
  });

  it('writes nothing when Login V2 is already required at the base URI', async () => {
    const { transport, calls } = recording({
      [ENDPOINTS.getInstanceFeatures]: { loginV2: { required: true, baseUri: BASE } },
    });
    expect(await client(transport).ensureLoginV2(BASE)).toBe(false);
    expect(calls.map((c) => c.path)).toEqual([ENDPOINTS.getInstanceFeatures]);
  });

  it('treats an answer without loginV2 as off', async () => {
    const { transport, calls } = recording({ [ENDPOINTS.getInstanceFeatures]: {} });
    expect(await client(transport).ensureLoginV2(BASE)).toBe(true);
    expect(calls).toHaveLength(2);
  });
});

describe('ZitadelInviteApi (tenant provisioning)', () => {
  it('an invited human has an unverified email and no password', async () => {
    const { transport, calls } = recording({
      '/zitadel.user.v2.UserService/CreateUser': { id: 'u1' },
    });
    const invite = client(transport) as unknown as {
      createInvitedHuman(spec: {
        orgId: string;
        email: string;
        givenName: string;
        familyName: string;
      }): Promise<string>;
    };
    const id = await invite.createInvitedHuman({
      orgId: 'o1',
      email: 'a@b.co',
      givenName: 'A',
      familyName: 'B',
    });
    expect(id).toBe('u1');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/zitadel.user.v2.UserService/CreateUser',
      body: {
        organizationId: 'o1',
        username: 'a@b.co',
        human: { email: { email: 'a@b.co', isVerified: false } },
      },
    });
    const body = calls[0]?.body as { human: Record<string, unknown> };
    expect(body.human).not.toHaveProperty('password');
  });

  it('the invite code links to the sign-in verify page', async () => {
    const { transport, calls } = recording({
      '/zitadel.user.v2.UserService/CreateInviteCode': {},
    });
    const invite = client(transport) as unknown as {
      sendInviteCode(userId: string, loginOrigin: string): Promise<void>;
    };
    await invite.sendInviteCode('u1', 'https://auth.example.com/');
    expect(calls).toEqual([
      expect.objectContaining({
        method: 'POST',
        path: '/zitadel.user.v2.UserService/CreateInviteCode',
        body: {
          userId: 'u1',
          sendCode: {
            applicationName: 'Business OS',
            urlTemplate:
              'https://auth.example.com/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&invite=true',
          },
        },
      }),
    ]);

    const long = recording({ '/zitadel.user.v2.UserService/CreateInviteCode': {} });
    const longInvite = client(long.transport) as unknown as {
      sendInviteCode(userId: string, loginOrigin: string): Promise<void>;
    };
    await longInvite.sendInviteCode('u1', 'https://' + 'a'.repeat(182));
    expect(long.calls[0]?.body).toEqual({
      userId: 'u1',
      sendCode: { applicationName: 'Business OS' },
    });
  });
});
