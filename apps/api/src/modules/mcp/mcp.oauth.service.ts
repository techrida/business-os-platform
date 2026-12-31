// OAuth 2.1 bridge for MCP clients. A public MCP client registers (RFC 7591), authorizes with
// PKCE S256 at ZITADEL through this API's fixed callback, then exchanges the one-time MCP code
// at our token endpoint. ZITADEL access and refresh tokens stay on the server; only a short-lived
// MCP authorization code travels in the client's redirect URI.
import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { AppConfig } from '../../platform/config/config';
import { createPkcePair, isValidPkceChallenge, randomToken, verifyPkceS256 } from './pkce';
import { MCP_STATE_STORE, type McpStateStore } from './mcp.state-store';

/** Discovery scopes requested from ZITADEL and advertised to MCP clients. */
export const MCP_SCOPES = ['openid', 'profile', 'email', 'offline_access'] as const;

/** How long a pending sign-in may wait for the user at ZITADEL. */
export const PENDING_SESSION_TTL_SECONDS = 600;
/** How long a one-time MCP authorization code stays redeemable. */
export const MCP_CODE_TTL_SECONDS = 300;
/** How long an MCP refresh handle stays valid. Upstream ZITADEL refresh tokens stay server-side. */
export const MCP_REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Used when ZITADEL omits expires_in, and the conservative fallback. */
const DEFAULT_EXPIRES_IN_SECONDS = 3600;

const PENDING_PREFIX = 'pending:';
const CLIENT_PREFIX = 'client:';
const CODE_PREFIX = 'code:';
const REFRESH_PREFIX = 'refresh:';

export type CompletesMode = 'client_callback' | 'browser_only';

export interface RegisteredClientRecord {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
  readonly createdAt: number;
}

export interface RegisteredClientResponse {
  readonly client_id: string;
  readonly client_name: string;
  readonly redirect_uris: readonly string[];
  readonly token_endpoint_auth_method: 'none';
  readonly grant_types: readonly string[];
  readonly response_types: readonly string[];
}

interface PendingSession {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly clientState: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: 'S256';
  readonly upstreamVerifier: string;
  readonly createdAt: number;
}

interface McpAuthCodeGrant {
  readonly code: string;
  readonly accessToken: string;
  readonly refreshToken?: string | undefined;
  readonly expiresIn: number;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly clientState: string;
  readonly idToken?: string | undefined;
}

interface McpRefreshGrant {
  readonly clientId: string;
  readonly upstreamRefreshToken: string;
}

export interface McpUserInfo {
  readonly sub: string;
  readonly name?: string;
  readonly email?: string;
  readonly preferred_username?: string;
}

export interface ConsentPrompt {
  readonly clientName: string;
  readonly redirectOrigin: string;
}

export interface CompleteResult {
  readonly redirectTo?: string;
  readonly mode: CompletesMode | 'consent_required';
  readonly user?: McpUserInfo;
  readonly consent?: ConsentPrompt;
}

export interface TokenResponse {
  readonly access_token: string;
  readonly token_type: 'Bearer';
  readonly expires_in: number;
  readonly refresh_token?: string;
}

/** OAuth-shaped error (RFC 6749 §5.2 / RFC 7591 §3.2.2) rendered by the controller. */
export class McpOAuthError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    readonly description?: string,
  ) {
    super(description ?? error);
    this.name = 'McpOAuthError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const trimSlash = (value: string): string => value.replace(/\/+$/, '');

const nonEmptyString = (value: unknown, max = 4096): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) return undefined;
  return trimmed;
};

const invalidRequest = (description: string): McpOAuthError =>
  new McpOAuthError(400, 'invalid_request', description);

/** application/x-www-form-urlencoded encoding of one value, as RFC 6749 §2.3.1 requires for Basic client auth. */
const formUrlEncode = (value: string): string =>
  new URLSearchParams([['value', value]]).toString().slice('value='.length);

/**
 * A redirect URI an MCP client may use: HTTPS anywhere, or HTTP on loopback
 * (127.0.0.1 / localhost) only. Rejects javascript:, data:, custom schemes, embedded credentials,
 * fragments and non-loopback HTTP.
 */
export function validateRedirectUri(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) {
    throw new McpOAuthError(400, 'invalid_redirect_uri', 'redirect_uris must be non-empty strings');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpOAuthError(400, 'invalid_redirect_uri', 'redirect_uri is not a valid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new McpOAuthError(
      400,
      'invalid_redirect_uri',
      'redirect_uri must use https:// or loopback http://',
    );
  }
  if (url.username !== '' || url.password !== '') {
    throw new McpOAuthError(400, 'invalid_redirect_uri', 'redirect_uri must not carry credentials');
  }
  if (url.hash !== '') {
    throw new McpOAuthError(400, 'invalid_redirect_uri', 'redirect_uri must not carry a fragment');
  }
  if (url.protocol === 'http:') {
    const host = url.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') {
      throw new McpOAuthError(
        400,
        'invalid_redirect_uri',
        'http redirect_uri is allowed only for 127.0.0.1 or localhost',
      );
    }
  }
  return value;
}

function decodeIdTokenUser(idToken: string | undefined): McpUserInfo | undefined {
  if (typeof idToken !== 'string') return undefined;
  const part = idToken.split('.')[1];
  if (part === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (!isRecord(parsed)) return undefined;
    const sub = typeof parsed.sub === 'string' ? parsed.sub : undefined;
    if (sub === undefined) return undefined;
    const name = typeof parsed.name === 'string' ? parsed.name : undefined;
    const email = typeof parsed.email === 'string' ? parsed.email : undefined;
    const preferred = parsed.preferred_username;
    const preferredUsername = typeof preferred === 'string' ? preferred : undefined;
    return {
      sub,
      ...(name === undefined ? {} : { name }),
      ...(email === undefined ? {} : { email }),
      ...(preferredUsername === undefined ? {} : { preferred_username: preferredUsername }),
    };
  } catch {
    return undefined;
  }
}

function expiresInOf(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_EXPIRES_IN_SECONDS;
}

@Injectable()
export class McpOAuthService {
  private readonly publicUrl: string;
  private readonly issuer: string;
  private readonly internalCallback: string;

  constructor(
    private readonly config: AppConfig,
    @Inject(MCP_STATE_STORE) private readonly store: McpStateStore,
  ) {
    this.publicUrl = trimSlash(config.MCP_PUBLIC_URL);
    this.issuer = trimSlash(config.OIDC_ISSUER);
    this.internalCallback = `${this.publicUrl}/mcp/callback`;
  }

  /** RFC 9728 protected-resource metadata, served at /v1/mcp/well-known/oauth-protected-resource. */
  protectedResourceMetadata(): Record<string, unknown> {
    return {
      resource: `${this.publicUrl}/api/mcp`,
      authorization_servers: [this.publicUrl],
      bearer_methods_supported: ['header'],
      scopes_supported: [...MCP_SCOPES],
    };
  }

  /** RFC 8414 authorization-server metadata, served at /v1/mcp/well-known/oauth-authorization-server. */
  authorizationServerMetadata(): Record<string, unknown> {
    return {
      issuer: this.publicUrl,
      authorization_endpoint: `${this.publicUrl}/api/mcp/oauth/authorize`,
      token_endpoint: `${this.publicUrl}/api/mcp/oauth/token`,
      registration_endpoint: `${this.publicUrl}/api/mcp/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    };
  }

  private oidcClientId(): string {
    const id = this.config.MCP_OIDC_CLIENT_ID ?? this.config.OIDC_CLIENT_ID;
    if (id === undefined || id.trim() === '') {
      throw new McpOAuthError(503, 'server_error', 'MCP sign-in is not configured');
    }
    return id;
  }

  private oidcClientSecret(): string | undefined {
    return this.config.MCP_OIDC_CLIENT_SECRET ?? this.config.OIDC_CLIENT_SECRET;
  }

  /** ZITADEL scopes the bridge requests: the MCP user scopes plus the project audience and org claims the API verifies. */
  private upstreamScopes(): string {
    return [
      ...MCP_SCOPES,
      `urn:zitadel:iam:org:project:id:${this.config.OIDC_AUDIENCE}:aud`,
      'urn:zitadel:iam:user:resourceowner',
    ].join(' ');
  }

  private isInternalCallback(uri: string): boolean {
    return uri === this.internalCallback;
  }

  /** RFC 7591 dynamic client registration for public PKCE clients. */
  async registerClient(input: unknown): Promise<RegisteredClientResponse> {
    if (!isRecord(input)) throw invalidRequest('The registration body must be a JSON object');
    const rawUris = input.redirect_uris;
    if (!Array.isArray(rawUris) || rawUris.length === 0) {
      throw new McpOAuthError(
        400,
        'invalid_redirect_uri',
        'redirect_uris must be a non-empty array',
      );
    }
    if (rawUris.length > 10) {
      throw new McpOAuthError(400, 'invalid_redirect_uri', 'At most 10 redirect_uris are allowed');
    }
    const redirectUris = [...new Set(rawUris.map((uri) => validateRedirectUri(uri)))];
    const authMethod = input.token_endpoint_auth_method;
    if (authMethod !== undefined && authMethod !== 'none') {
      throw new McpOAuthError(
        400,
        'invalid_client_metadata',
        'token_endpoint_auth_method must be "none" for public MCP clients',
      );
    }
    if (input.grant_types !== undefined) {
      if (
        !Array.isArray(input.grant_types) ||
        !input.grant_types.every((g) => g === 'authorization_code' || g === 'refresh_token') ||
        !input.grant_types.includes('authorization_code')
      ) {
        throw new McpOAuthError(
          400,
          'invalid_client_metadata',
          'grant_types must include authorization_code and only supported grants',
        );
      }
    }
    if (input.response_types !== undefined) {
      if (
        !Array.isArray(input.response_types) ||
        !input.response_types.every((r) => r === 'code')
      ) {
        throw new McpOAuthError(
          400,
          'invalid_client_metadata',
          'response_types must contain only "code"',
        );
      }
    }
    const clientName =
      typeof input.client_name === 'string' && input.client_name.trim() !== ''
        ? input.client_name.trim().slice(0, 200)
        : 'MCP client';
    const clientId = randomUUID();
    const record: RegisteredClientRecord = {
      clientId,
      clientName,
      redirectUris,
      createdAt: Date.now(),
    };
    await this.store.set(`${CLIENT_PREFIX}${clientId}`, record);
    return {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    };
  }

  /** Validate the client's authorization request (or start browser-only sign-in) and redirect to ZITADEL. */
  async authorize(query: Record<string, unknown>): Promise<{ redirectUrl: string }> {
    const isBrowserOnly =
      Object.keys(query).length === 0 ||
      (query.mode === 'browser' &&
        query.client_id === undefined &&
        query.redirect_uri === undefined &&
        query.code_challenge === undefined);

    let clientId: string;
    let clientName: string;
    let redirectUri: string;
    let codeChallenge: string;
    let state: string;

    if (isBrowserOnly) {
      clientId = 'browser-only';
      clientName = 'Business OS MCP setup';
      redirectUri = this.internalCallback;
      codeChallenge = createPkcePair().challenge;
      state = randomToken(16);
    } else {
      const parsedClientId = nonEmptyString(query.client_id, 200);
      if (parsedClientId === undefined) throw invalidRequest('client_id is required');
      const parsedRedirectUri = nonEmptyString(query.redirect_uri, 2048);
      if (parsedRedirectUri === undefined) throw invalidRequest('redirect_uri is required');
      const internal = this.isInternalCallback(parsedRedirectUri);
      const client = await this.store.get<RegisteredClientRecord>(
        `${CLIENT_PREFIX}${parsedClientId}`,
      );
      if (client === undefined) {
        throw new McpOAuthError(400, 'invalid_client', 'Unknown client_id');
      }
      if (!internal && !client.redirectUris.includes(parsedRedirectUri)) {
        throw new McpOAuthError(
          400,
          'invalid_request',
          'redirect_uri is not registered for this client',
        );
      }
      if (query.response_type !== 'code') {
        throw invalidRequest('response_type must be code');
      }
      const parsedChallenge = query.code_challenge;
      if (!isValidPkceChallenge(parsedChallenge)) {
        throw invalidRequest('code_challenge must be a valid S256 PKCE challenge');
      }
      if (query.code_challenge_method !== 'S256') {
        throw invalidRequest('code_challenge_method must be S256');
      }
      const parsedState = nonEmptyString(query.state, 1024);
      if (parsedState === undefined) throw invalidRequest('state is required');

      clientId = parsedClientId;
      clientName = client.clientName;
      redirectUri = parsedRedirectUri;
      codeChallenge = parsedChallenge;
      state = parsedState;
    }

    const oidcClientId = this.oidcClientId();
    const upstreamPkce = createPkcePair();
    const upstreamState = randomToken(32);
    const pending: PendingSession = {
      clientId,
      clientName,
      redirectUri,
      clientState: state,
      codeChallenge,
      codeChallengeMethod: 'S256',
      upstreamVerifier: upstreamPkce.verifier,
      createdAt: Date.now(),
    };
    await this.store.set(`${PENDING_PREFIX}${upstreamState}`, pending, PENDING_SESSION_TTL_SECONDS);

    const url = new URL(`${this.issuer}/oauth/v2/authorize`);
    url.searchParams.set('client_id', oidcClientId);
    url.searchParams.set('redirect_uri', this.internalCallback);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', this.upstreamScopes());
    url.searchParams.set('code_challenge', upstreamPkce.challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', upstreamState);
    return { redirectUrl: url.toString() };
  }

  /**
   * Complete the ZITADEL sign-in. For a registered MCP client this first returns a consent prompt; the browser page
   * calls again with approve: true (or false to deny) before any tokens are exchanged or a code is redirected.
   */
  async complete(input: unknown): Promise<CompleteResult> {
    if (!isRecord(input)) throw invalidRequest('The callback body must be a JSON object');
    const code = nonEmptyString(input.code);
    const state = nonEmptyString(input.state);
    if (code === undefined || state === undefined) {
      throw invalidRequest('code and state are required');
    }
    const pendingKey = `${PENDING_PREFIX}${state}`;
    const pending = await this.store.get<PendingSession>(pendingKey);
    if (pending === undefined) {
      throw new McpOAuthError(400, 'invalid_grant', 'The sign-in session is unknown or expired');
    }
    if (!this.isInternalCallback(pending.redirectUri)) {
      if (input.approve === false) {
        await this.store.take<PendingSession>(pendingKey);
        throw new McpOAuthError(400, 'access_denied', 'The user denied the connection');
      }
      if (input.approve !== true) {
        return {
          mode: 'consent_required',
          consent: {
            clientName: pending.clientName,
            redirectOrigin: new URL(pending.redirectUri).origin,
          },
        };
      }
    }
    const consumed = await this.store.take<PendingSession>(pendingKey);
    if (consumed === undefined) {
      throw new McpOAuthError(400, 'invalid_grant', 'The sign-in session is unknown or expired');
    }
    const oidcClientId = this.oidcClientId();
    const token = await this.exchangeZitadelCode(code, consumed.upstreamVerifier, oidcClientId);
    const mcpCode = `mcp_${randomToken(32)}`;
    const grant: McpAuthCodeGrant = {
      code: mcpCode,
      accessToken: token.accessToken,
      ...(token.refreshToken === undefined ? {} : { refreshToken: token.refreshToken }),
      expiresIn: token.expiresIn,
      clientId: consumed.clientId,
      redirectUri: consumed.redirectUri,
      codeChallenge: consumed.codeChallenge,
      clientState: consumed.clientState,
      ...(token.idToken === undefined ? {} : { idToken: token.idToken }),
    };
    await this.store.set(`${CODE_PREFIX}${mcpCode}`, grant, MCP_CODE_TTL_SECONDS);

    const destination = new URL(consumed.redirectUri);
    destination.searchParams.set('code', mcpCode);
    destination.searchParams.set('state', consumed.clientState);
    const mode: CompletesMode = this.isInternalCallback(consumed.redirectUri)
      ? 'browser_only'
      : 'client_callback';
    const user = decodeIdTokenUser(token.idToken);
    return {
      redirectTo: destination.toString(),
      mode,
      ...(user === undefined ? {} : { user }),
    };
  }

  private async exchangeZitadelCode(
    code: string,
    verifier: string,
    clientId: string,
  ): Promise<{
    accessToken: string;
    refreshToken?: string | undefined;
    expiresIn: number;
    idToken?: string | undefined;
  }> {
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.internalCallback,
      code_verifier: verifier,
    });
    const json = await this.postToken(form, clientId, this.oidcClientSecret());
    const accessToken = json.access_token;
    if (typeof accessToken !== 'string' || accessToken.length === 0) {
      throw new McpOAuthError(
        502,
        'server_error',
        'The identity provider returned no access token',
      );
    }
    const refreshToken = typeof json.refresh_token === 'string' ? json.refresh_token : undefined;
    const idToken = typeof json.id_token === 'string' ? json.id_token : undefined;
    return {
      accessToken,
      ...(refreshToken === undefined ? {} : { refreshToken }),
      expiresIn: expiresInOf(json.expires_in),
      ...(idToken === undefined ? {} : { idToken }),
    };
  }

  private async postToken(
    form: URLSearchParams,
    clientId: string,
    clientSecret: string | undefined,
  ): Promise<Record<string, unknown>> {
    const body = new URLSearchParams(form);
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    };
    if (clientSecret === undefined) {
      body.set('client_id', clientId);
    } else {
      // RFC 6749 §2.3.1: form-url-encode the id and secret before HTTP Basic encoding.
      const credentials = `${formUrlEncode(clientId)}:${formUrlEncode(clientSecret)}`;
      headers.authorization = `Basic ${Buffer.from(credentials).toString('base64')}`;
    }
    let response: Response;
    try {
      response = await fetch(`${this.issuer}/oauth/v2/token`, {
        method: 'POST',
        headers,
        body: body.toString(),
      });
    } catch {
      throw new McpOAuthError(502, 'server_error', 'The identity provider could not be reached');
    }
    let parsed: unknown;
    const text = await response.text();
    try {
      parsed = text === '' ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const upstreamError =
        isRecord(parsed) && typeof parsed.error === 'string' ? parsed.error : undefined;
      const upstreamDescription =
        isRecord(parsed) && typeof parsed.error_description === 'string'
          ? parsed.error_description
          : undefined;
      const status = response.status === 400 ? 400 : 502;
      throw new McpOAuthError(
        status,
        upstreamError ?? (response.status === 400 ? 'invalid_grant' : 'server_error'),
        upstreamDescription ?? 'The identity provider refused the token request',
      );
    }
    if (!isRecord(parsed)) {
      throw new McpOAuthError(
        502,
        'server_error',
        'The identity provider returned an invalid answer',
      );
    }
    return parsed;
  }

  /** OAuth token endpoint: PKCE code exchange and refresh-token proxy. */
  async token(input: unknown): Promise<Record<string, unknown>> {
    if (!isRecord(input)) throw invalidRequest('The token body must be form or JSON parameters');
    const grantType = nonEmptyString(input.grant_type, 100);
    if (grantType === undefined) throw invalidRequest('grant_type is required');
    if (grantType === 'authorization_code') return this.exchangeMcpCode(input);
    if (grantType === 'refresh_token') return this.refreshToken(input);
    throw new McpOAuthError(400, 'unsupported_grant_type', 'Unsupported grant_type');
  }

  private async exchangeMcpCode(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const code = nonEmptyString(input.code);
    const clientId = nonEmptyString(input.client_id, 200);
    const redirectUri = nonEmptyString(input.redirect_uri, 2048);
    const codeVerifier = input.code_verifier;
    if (
      code === undefined ||
      clientId === undefined ||
      redirectUri === undefined ||
      typeof codeVerifier !== 'string' ||
      codeVerifier.length === 0
    ) {
      throw invalidRequest('code, client_id, redirect_uri and code_verifier are required');
    }
    const grant = await this.store.take<McpAuthCodeGrant>(`${CODE_PREFIX}${code}`);
    if (grant === undefined) {
      throw new McpOAuthError(400, 'invalid_grant', 'The authorization code is unknown or expired');
    }
    if (grant.clientId !== clientId) {
      throw new McpOAuthError(
        400,
        'invalid_grant',
        'client_id does not match the authorization code',
      );
    }
    if (grant.redirectUri !== redirectUri) {
      throw new McpOAuthError(
        400,
        'invalid_grant',
        'redirect_uri does not match the authorization code',
      );
    }
    if (!verifyPkceS256(codeVerifier, grant.codeChallenge)) {
      throw new McpOAuthError(400, 'invalid_grant', 'PKCE verification failed');
    }
    const response: Record<string, unknown> = {
      access_token: grant.accessToken,
      token_type: 'Bearer',
      expires_in: grant.expiresIn,
    };
    if (grant.refreshToken !== undefined) {
      response.refresh_token = await this.issueRefreshHandle(clientId, grant.refreshToken);
    }
    return response;
  }

  /** Store the upstream refresh token server-side and give the MCP client an opaque handle bound to its client id. */
  private async issueRefreshHandle(
    clientId: string,
    upstreamRefreshToken: string,
  ): Promise<string> {
    const handle = `mcp_r_${randomToken(32)}`;
    const grant: McpRefreshGrant = { clientId, upstreamRefreshToken };
    await this.store.set(`${REFRESH_PREFIX}${handle}`, grant, MCP_REFRESH_TTL_SECONDS);
    return handle;
  }

  /**
   * Refresh through a rotating MCP handle. The raw ZITADEL refresh token never leaves the server, and a handle is
   * single-use and bound to the public client that redeemed the authorization code.
   */
  private async refreshToken(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const refreshToken = nonEmptyString(input.refresh_token, 8192);
    if (refreshToken === undefined) throw invalidRequest('refresh_token is required');
    const clientId = nonEmptyString(input.client_id, 200);
    if (clientId === undefined) throw invalidRequest('client_id is required');
    const grant = await this.store.take<McpRefreshGrant>(`${REFRESH_PREFIX}${refreshToken}`);
    if (grant === undefined || grant.clientId !== clientId) {
      throw new McpOAuthError(
        400,
        'invalid_grant',
        'The refresh token is unknown, expired or not for this client',
      );
    }
    const oidcClientId = this.oidcClientId();
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: grant.upstreamRefreshToken,
    });
    const json = await this.postToken(form, oidcClientId, this.oidcClientSecret());
    const { refresh_token: rotated, ...rest } = json;
    const nextUpstream =
      typeof rotated === 'string' && rotated.length > 0 ? rotated : grant.upstreamRefreshToken;
    return {
      ...rest,
      token_type: typeof rest.token_type === 'string' ? rest.token_type : 'Bearer',
      refresh_token: await this.issueRefreshHandle(clientId, nextUpstream),
    };
  }
}
