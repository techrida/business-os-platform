import { createHash } from 'node:crypto';

import type { AppConfig } from '../../platform/config/config';
import { describe, expect, it, vi, afterEach } from 'vitest';

import { McpOAuthError, McpOAuthService, validateRedirectUri } from './mcp.oauth.service';
import { MemoryMcpStateStore } from './mcp.state-store';
import { createPkcePair, s256Challenge } from './pkce';

const ISSUER = 'https://auth.example.com';
const PUBLIC_URL = 'https://bos.example.com';
const OIDC_CLIENT = 'mcp-oidc-client';

const config = {
  MCP_PUBLIC_URL: PUBLIC_URL,
  OIDC_ISSUER: ISSUER,
  OIDC_AUDIENCE: 'project-1',
  OIDC_CLIENT_ID: 'workspace-client',
  OIDC_CLIENT_SECRET: 'workspace-secret',
  MCP_OIDC_CLIENT_ID: OIDC_CLIENT,
  MCP_OIDC_CLIENT_SECRET: 'oidc-secret',
} as unknown as AppConfig;

const REDIRECT = 'http://127.0.0.1:7777/callback';

const b64url = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const idToken = `${b64url({ alg: 'none' })}.${b64url({ sub: 'user-1', name: 'Ada', email: 'ada@example.com' })}.sig`;

function makeService() {
  return new McpOAuthService(config, new MemoryMcpStateStore());
}

const formOf = (body: unknown): URLSearchParams =>
  new URLSearchParams(typeof body === 'string' ? body : '');

function redirectOf(result: { redirectTo?: string }): URL {
  if (result.redirectTo === undefined) throw new Error('expected a redirectTo value');
  return new URL(result.redirectTo);
}

function tokenFetchMock(overrides: Record<string, unknown> = {}) {
  return vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url !== `${ISSUER}/oauth/v2/token`) {
      return Promise.resolve(new Response('not found', { status: 404 }));
    }
    expect(init?.method).toBe('POST');
    const form = formOf(init?.body);
    expect(form.get('grant_type')).toBe('authorization_code');
    return Promise.resolve(
      Response.json({
        access_token: 'zitadel-access',
        refresh_token: 'zitadel-refresh',
        expires_in: 3600,
        token_type: 'Bearer',
        id_token: idToken,
        ...overrides,
      }),
    );
  });
}

async function registerAndAuthorize(
  service: McpOAuthService,
  options: { verifier?: string; redirectUri?: string; clientId?: string } = {},
) {
  let clientId = options.clientId;
  if (clientId === undefined) {
    const client = await service.registerClient({
      client_name: 'Test MCP',
      redirect_uris: [options.redirectUri ?? REDIRECT],
    });
    clientId = client.client_id;
  }
  const verifier = options.verifier ?? createPkcePair().verifier;
  const challenge = s256Challenge(verifier);
  const result = await service.authorize({
    client_id: clientId,
    redirect_uri: options.redirectUri ?? REDIRECT,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'client-state',
  });
  return { clientId, verifier, challenge, result };
}

/** Run registration, browser completion and code redemption to obtain a bound MCP refresh handle. */
async function obtainRefreshHandle(service: McpOAuthService) {
  const fetchMock = tokenFetchMock();
  vi.stubGlobal('fetch', fetchMock);
  const { result, clientId, verifier } = await registerAndAuthorize(service);
  const upstreamState = new URL(result.redirectUrl).searchParams.get('state');
  const completed = await service.complete({
    code: 'upstream-code',
    state: upstreamState,
    approve: true,
  });
  const mcpCode = redirectOf(completed).searchParams.get('code') ?? '';
  const tokens = await service.token({
    grant_type: 'authorization_code',
    code: mcpCode,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  });
  return { clientId, handle: tokens.refresh_token as string, tokens };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MCP OAuth discovery metadata', () => {
  it('publishes RFC 9728 protected-resource metadata', () => {
    expect(makeService().protectedResourceMetadata()).toEqual({
      resource: `${PUBLIC_URL}/api/mcp`,
      authorization_servers: [PUBLIC_URL],
      bearer_methods_supported: ['header'],
      scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
    });
  });

  it('publishes RFC 8414 authorization-server metadata', () => {
    expect(makeService().authorizationServerMetadata()).toEqual({
      issuer: PUBLIC_URL,
      authorization_endpoint: `${PUBLIC_URL}/api/mcp/oauth/authorize`,
      token_endpoint: `${PUBLIC_URL}/api/mcp/oauth/token`,
      registration_endpoint: `${PUBLIC_URL}/api/mcp/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  });
});

describe('dynamic client registration', () => {
  it.each([
    'http://127.0.0.1:33418/callback',
    'http://127.0.0.1/callback',
    'http://localhost:8080/cb',
    'https://client.example.com/oauth/callback',
  ])('accepts the redirect URI %s', (uri) => {
    expect(validateRedirectUri(uri)).toBe(uri);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'http://evil.example.com/callback',
    'http://10.0.0.1/callback',
    'ftp://127.0.0.1/callback',
    'https://user:pass@client.example.com/cb',
    'https://client.example.com/cb#fragment',
    'not a url',
    '',
  ])('rejects the unsafe redirect URI %s', (uri) => {
    expect(() => validateRedirectUri(uri)).toThrow(McpOAuthError);
  });

  it('returns the RFC 7591 public-client response fields', async () => {
    const service = makeService();
    const response = await service.registerClient({
      client_name: 'Claude',
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
    expect(response).toMatchObject({
      client_name: 'Claude',
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
    expect(typeof response.client_id).toBe('string');
    expect(response.client_id.length).toBeGreaterThan(10);
  });

  it('rejects non-public auth methods, bad grant types and empty redirect lists', async () => {
    const service = makeService();
    await expect(
      service.registerClient({
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'client_secret_basic',
      }),
    ).rejects.toMatchObject({ status: 400, error: 'invalid_client_metadata' });
    await expect(
      service.registerClient({ redirect_uris: [REDIRECT], grant_types: ['client_credentials'] }),
    ).rejects.toMatchObject({ error: 'invalid_client_metadata' });
    await expect(service.registerClient({ redirect_uris: [] })).rejects.toMatchObject({
      error: 'invalid_redirect_uri',
    });
    await expect(
      service.registerClient({ redirect_uris: ['http://evil.example.com/cb'] }),
    ).rejects.toMatchObject({ error: 'invalid_redirect_uri' });
  });
});

describe('authorize, complete and token', () => {
  it('redirects to ZITADEL with PKCE S256 and the fixed callback', async () => {
    const service = makeService();
    const { result, challenge } = await registerAndAuthorize(service);
    const url = new URL(result.redirectUrl);
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/oauth/v2/authorize`);
    expect(url.searchParams.get('client_id')).toBe(OIDC_CLIENT);
    expect(url.searchParams.get('redirect_uri')).toBe(`${PUBLIC_URL}/mcp/callback`);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe(
      'openid profile email offline_access urn:zitadel:iam:org:project:id:project-1:aud urn:zitadel:iam:user:resourceowner',
    );
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).not.toBe(challenge);
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('state')).toBeTruthy();
  });

  it.each([
    [{ response_type: 'token' }, 'response_type must be code'],
    [{ code_challenge_method: 'plain' }, 'code_challenge_method must be S256'],
    [{ code_challenge: 'short' }, 'code_challenge must be a valid S256 PKCE challenge'],
    [{ state: undefined }, 'state is required'],
  ])('rejects an invalid authorize request %#', async (override, message) => {
    const service = makeService();
    const client = await service.registerClient({ redirect_uris: [REDIRECT] });
    await expect(
      service.authorize({
        client_id: client.client_id,
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: createPkcePair().challenge,
        code_challenge_method: 'S256',
        state: 's',
        ...override,
      }),
    ).rejects.toThrow(message);
  });

  it('rejects an unknown client or an unregistered redirect URI', async () => {
    const service = makeService();
    const challenge = createPkcePair().challenge;
    await expect(
      service.authorize({
        client_id: 'unknown',
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 's',
      }),
    ).rejects.toMatchObject({ error: 'invalid_client' });
    const client = await service.registerClient({ redirect_uris: [REDIRECT] });
    await expect(
      service.authorize({
        client_id: client.client_id,
        redirect_uri: 'http://127.0.0.1:9999/other',
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 's',
      }),
    ).rejects.toThrow('redirect_uri is not registered');
  });

  it('completes the flow once, keeps tokens out of the redirect URL and redeems the code once with PKCE', async () => {
    const service = makeService();
    const fetchMock = tokenFetchMock();
    vi.stubGlobal('fetch', fetchMock);
    const { result, clientId, verifier } = await registerAndAuthorize(service);
    const upstreamState = new URL(result.redirectUrl).searchParams.get('state');
    expect(upstreamState).toBeTruthy();

    const completed = await service.complete({
      code: 'zitadel-code',
      state: upstreamState,
      approve: true,
    });
    expect(completed.mode).toBe('client_callback');
    expect(completed.user).toEqual({
      sub: 'user-1',
      name: 'Ada',
      email: 'ada@example.com',
    });
    const callback = redirectOf(completed);
    expect(`${callback.origin}${callback.pathname}`).toBe(REDIRECT);
    expect(callback.searchParams.get('state')).toBe('client-state');
    const mcpCode = callback.searchParams.get('code');
    expect(mcpCode).toBeTruthy();
    expect(completed.redirectTo).not.toContain('zitadel-access');
    expect(completed.redirectTo).not.toContain('zitadel-refresh');

    // The upstream exchange used the internal PKCE verifier, fixed callback and client secret basic.
    const exchangeInit = fetchMock.mock.calls[0]?.[1];
    const form = formOf(exchangeInit?.body);
    expect(form.get('code')).toBe('zitadel-code');
    expect(form.get('redirect_uri')).toBe(`${PUBLIC_URL}/mcp/callback`);
    expect(form.get('client_id')).toBeNull();
    expect(new Headers(exchangeInit?.headers).get('authorization')).toBe(
      `Basic ${Buffer.from(`${OIDC_CLIENT}:oidc-secret`).toString('base64')}`,
    );
    const upstreamChallenge = new URL(result.redirectUrl).searchParams.get('code_challenge');
    expect(s256Challenge(form.get('code_verifier') ?? '')).toBe(upstreamChallenge);

    // Replaying the callback state fails: the pending session was consumed.
    await expect(
      service.complete({ code: 'zitadel-code', state: upstreamState, approve: true }),
    ).rejects.toMatchObject({
      error: 'invalid_grant',
    });

    // A wrong verifier does not yield tokens.
    await expect(
      service.token({
        grant_type: 'authorization_code',
        code: mcpCode,
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_verifier: createPkcePair().verifier,
      }),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
    void verifier;
  });

  it('exchanges the one-time MCP code for the stored tokens with a correct verifier', async () => {
    const service = makeService();
    vi.stubGlobal('fetch', tokenFetchMock());
    const { result, clientId, verifier } = await registerAndAuthorize(service, {
      verifier: createPkcePair().verifier,
    });
    const upstreamState = new URL(result.redirectUrl).searchParams.get('state');
    const completed = await service.complete({
      code: 'upstream-code',
      state: upstreamState,
      approve: true,
    });
    const mcpCode = redirectOf(completed).searchParams.get('code') ?? '';

    const tokens = await service.token({
      grant_type: 'authorization_code',
      code: mcpCode,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(tokens).toMatchObject({
      access_token: 'zitadel-access',
      token_type: 'Bearer',
      expires_in: 3600,
    });
    expect(tokens.refresh_token).toMatch(/^mcp_r_/);
    expect(tokens.refresh_token).not.toBe('zitadel-refresh');

    // The code is one-time: a second exchange fails.
    await expect(
      service.token({
        grant_type: 'authorization_code',
        code: mcpCode,
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
      }),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
  });

  it('fails the token exchange when the PKCE verifier is wrong, even with a digest of the right shape', async () => {
    const service = makeService();
    vi.stubGlobal('fetch', tokenFetchMock());
    const { result, clientId, challenge } = await registerAndAuthorize(service);
    const upstreamState = new URL(result.redirectUrl).searchParams.get('state');
    const completed = await service.complete({
      code: 'upstream-code',
      state: upstreamState,
      approve: true,
    });
    const mcpCode = redirectOf(completed).searchParams.get('code') ?? '';
    const wrongVerifier = createPkcePair().verifier;
    expect(createHash('sha256').update(wrongVerifier).digest('base64url')).not.toBe(challenge);
    await expect(
      service.token({
        grant_type: 'authorization_code',
        code: mcpCode,
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_verifier: wrongVerifier,
      }),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
  });

  it('requires explicit consent for a registered client before exchanging the code', async () => {
    const service = makeService();
    const fetchMock = tokenFetchMock();
    vi.stubGlobal('fetch', fetchMock);
    const { result, clientId } = await registerAndAuthorize(service);
    const upstreamState = new URL(result.redirectUrl).searchParams.get('state');
    const first = await service.complete({ code: 'upstream-code', state: upstreamState });
    expect(first).toMatchObject({
      mode: 'consent_required',
      consent: { clientName: 'Test MCP', redirectOrigin: 'http://127.0.0.1:7777' },
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const approved = await service.complete({
      code: 'upstream-code',
      state: upstreamState,
      approve: true,
    });
    expect(approved.mode).toBe('client_callback');
    expect(approved.redirectTo).toContain('http://127.0.0.1:7777/callback?');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Denying consumes the pending session and never exchanges the code.
    const second = await registerAndAuthorize(service);
    const denyState = new URL(second.result.redirectUrl).searchParams.get('state');
    await expect(
      service.complete({ code: 'upstream-code', state: denyState, approve: false }),
    ).rejects.toMatchObject({ error: 'access_denied' });
    await expect(
      service.complete({ code: 'upstream-code', state: denyState, approve: true }),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    void clientId;
  });

  it('allows the built-in callback as redirect_uri and marks the session browser_only', async () => {
    const service = makeService();
    vi.stubGlobal('fetch', tokenFetchMock());
    const client = await service.registerClient({ redirect_uris: [REDIRECT] });
    const verifier = createPkcePair().verifier;
    const result = await service.authorize({
      client_id: client.client_id,
      redirect_uri: `${PUBLIC_URL}/mcp/callback`,
      response_type: 'code',
      code_challenge: s256Challenge(verifier),
      code_challenge_method: 'S256',
      state: 's1',
    });
    const upstreamState = new URL(result.redirectUrl).searchParams.get('state');
    const completed = await service.complete({ code: 'c', state: upstreamState });
    expect(completed.mode).toBe('browser_only');
    expect(redirectOf(completed).toString().startsWith(`${PUBLIC_URL}/mcp/callback?`)).toBe(true);
  });

  it('refreshes through a rotating bound handle and keeps the upstream refresh token server-side', async () => {
    const service = makeService();
    const { clientId, handle } = await obtainRefreshHandle(service);
    expect(handle).toMatch(/^mcp_r_/);

    const refreshMock = vi.fn(() =>
      Promise.resolve(
        Response.json({
          access_token: 'new-access',
          token_type: 'Bearer',
          expires_in: 1800,
          refresh_token: 'new-upstream-refresh',
        }),
      ),
    );
    vi.stubGlobal('fetch', refreshMock);
    const result = await service.token({
      grant_type: 'refresh_token',
      refresh_token: handle,
      client_id: clientId,
    });
    expect(result).toMatchObject({ access_token: 'new-access', token_type: 'Bearer' });
    expect(result.refresh_token).toMatch(/^mcp_r_/);
    expect(result.refresh_token).not.toBe(handle);
    expect(JSON.stringify(result)).not.toContain('new-upstream-refresh');

    const [, init] = refreshMock.mock.calls[0] as unknown as [string, RequestInit];
    const form = formOf(init.body);
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('zitadel-refresh');
    expect(form.get('client_id')).toBeNull();
    expect(new Headers(init.headers).get('authorization')).toBe(
      `Basic ${Buffer.from(`${OIDC_CLIENT}:oidc-secret`).toString('base64')}`,
    );

    // Old handle is single-use, and a handle is bound to the client that redeemed its code.
    await expect(
      service.token({ grant_type: 'refresh_token', refresh_token: handle, client_id: clientId }),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
    await expect(
      service.token({
        grant_type: 'refresh_token',
        refresh_token: result.refresh_token,
        client_id: 'another-client',
      }),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
  });

  it('requires the client_id when refreshing', async () => {
    const service = makeService();
    await expect(
      service.token({ grant_type: 'refresh_token', refresh_token: 'mcp_r_anything' }),
    ).rejects.toMatchObject({ error: 'invalid_request' });
  });

  it('form-url-encodes the Basic client credentials per RFC 6749 §2.3.1', async () => {
    const service = new McpOAuthService(
      { ...config, MCP_OIDC_CLIENT_SECRET: 'p@ss word+~*' },
      new MemoryMcpStateStore(),
    );
    const { clientId, handle } = await obtainRefreshHandle(service);
    const refreshMock = vi.fn(() => Promise.resolve(Response.json({ access_token: 'new-access' })));
    vi.stubGlobal('fetch', refreshMock);
    await service.token({
      grant_type: 'refresh_token',
      refresh_token: handle,
      client_id: clientId,
    });
    const [, init] = refreshMock.mock.calls[0] as unknown as [string, RequestInit];
    const authorization = new Headers(init.headers).get('authorization') ?? '';
    expect(Buffer.from(authorization.slice('Basic '.length), 'base64').toString()).toBe(
      `${OIDC_CLIENT}:p%40ss+word%2B%7E*`,
    );
  });

  it('sends client_id in the body when the OIDC client has no secret', async () => {
    const service = new McpOAuthService(
      {
        ...config,
        MCP_OIDC_CLIENT_SECRET: undefined,
        OIDC_CLIENT_SECRET: undefined,
      },
      new MemoryMcpStateStore(),
    );
    const { clientId, handle } = await obtainRefreshHandle(service);
    const refreshMock = vi.fn(() => Promise.resolve(Response.json({ access_token: 'new-access' })));
    vi.stubGlobal('fetch', refreshMock);
    await service.token({
      grant_type: 'refresh_token',
      refresh_token: handle,
      client_id: clientId,
    });
    const [, init] = refreshMock.mock.calls[0] as unknown as [string, RequestInit];
    const form = formOf(init.body);
    expect(form.get('client_id')).toBe(OIDC_CLIENT);
    expect(new Headers(init.headers).get('authorization')).toBeNull();
  });

  it('rejects unsupported grant types and unknown or expired state', async () => {
    const service = makeService();
    await expect(service.token({ grant_type: 'password' })).rejects.toMatchObject({
      error: 'unsupported_grant_type',
    });
    await expect(service.complete({ code: 'c', state: 'missing' })).rejects.toMatchObject({
      error: 'invalid_grant',
    });
    await expect(service.complete({ code: 'c' })).rejects.toMatchObject({
      error: 'invalid_request',
    });
  });
});
