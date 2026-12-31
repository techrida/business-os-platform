import 'reflect-metadata';

import type { Server } from 'node:http';

import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { IS_PUBLIC_KEY } from '../../platform/auth/public.decorator';
import { assertRoutePolicy } from '../../platform/authz/route-policy.check';
import { AppConfig } from '../../platform/config/config';
import { McpController } from './mcp.controller';
import { McpOAuthController, McpWellKnownController } from './mcp.oauth.controller';
import { McpOAuthExceptionFilter } from './mcp-oauth.filter';
import { McpOAuthService } from './mcp.oauth.service';
import { McpServerService, MCP_FETCH } from './mcp.server.service';
import { MCP_STATE_STORE, MemoryMcpStateStore } from './mcp.state-store';
import { McpUnauthorizedFilter } from './mcp-unauthorized.filter';
import { createPkcePair } from './pkce';

const ISSUER = 'https://auth.example.com';
const PUBLIC_URL = 'https://bos.example.com';
const OIDC_CLIENT = 'mcp-oidc-client';

const b64url = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const ID_TOKEN = `${b64url({ alg: 'none' })}.${b64url({ sub: 'user-1', name: 'Ada' })}.sig`;

const config = {
  API_PORT: 3123,
  MCP_PUBLIC_URL: PUBLIC_URL,
  OIDC_ISSUER: ISSUER,
  OIDC_AUDIENCE: 'project-1',
  OIDC_CLIENT_ID: 'workspace-client',
  MCP_OIDC_CLIENT_ID: OIDC_CLIENT,
} as unknown as AppConfig;

class TestAuthGuard implements CanActivate {
  private readonly reflector = new Reflector();

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) return true;
    const req = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    if (req.headers.authorization === undefined) {
      throw new UnauthorizedException('Missing or invalid bearer token');
    }
    return true;
  }
}

const fetchMock = vi.fn((url: string) => {
  if (url === `${ISSUER}/oauth/v2/token`) {
    return Promise.resolve(
      Response.json({
        access_token: 'zitadel-access',
        refresh_token: 'zitadel-refresh',
        expires_in: 3600,
        token_type: 'Bearer',
        id_token: ID_TOKEN,
      }),
    );
  }
  if (url === 'http://127.0.0.1:3123/v1/me') {
    return Promise.resolve(Response.json({ userId: 'user-1' }));
  }
  return Promise.resolve(new Response('not found', { status: 404 }));
});

let nestApp: INestApplication;

beforeAll(async () => {
  vi.stubGlobal('fetch', fetchMock);
  const moduleRef = await Test.createTestingModule({
    controllers: [McpController, McpOAuthController, McpWellKnownController],
    providers: [
      { provide: AppConfig, useValue: config },
      { provide: MCP_FETCH, useValue: fetchMock },
      { provide: MCP_STATE_STORE, useValue: new MemoryMcpStateStore() },
      McpServerService,
      McpOAuthService,
      McpUnauthorizedFilter,
      McpOAuthExceptionFilter,
      { provide: APP_GUARD, useValue: new TestAuthGuard() },
    ],
  }).compile();
  nestApp = moduleRef.createNestApplication({ logger: ['error', 'warn'] });
  await nestApp.init();
});

afterAll(async () => {
  await nestApp?.close();
  vi.unstubAllGlobals();
});

const http = () => request(nestApp.getHttpServer() as Server);

describe('MCP HTTP surface', () => {
  it('has every MCP and OAuth route covered by the route-policy markers', () => {
    expect(() => assertRoutePolicy(nestApp)).not.toThrow();
  });

  it('answers an unauthenticated POST /v1/mcp with 401 and the RFC 9728 WWW-Authenticate pointer', async () => {
    const response = await http()
      .post('/v1/mcp')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(response.status).toBe(401);
    expect(response.headers['www-authenticate']).toBe(
      `Bearer resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource"`,
    );
    expect(response.body).toMatchObject({ error: { code: 'unauthenticated' } });
  });

  it('serves metadata publicly, GET /v1/mcp as 405 and DELETE /v1/mcp as 204', async () => {
    const resource = await http().get('/v1/mcp/well-known/oauth-protected-resource');
    expect(resource.status).toBe(200);
    expect(resource.body).toEqual({
      resource: `${PUBLIC_URL}/api/mcp`,
      authorization_servers: [PUBLIC_URL],
      bearer_methods_supported: ['header'],
      scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
    });
    const server = await http().get('/v1/mcp/well-known/oauth-authorization-server');
    expect(server.status).toBe(200);
    expect(server.body).toMatchObject({
      issuer: PUBLIC_URL,
      authorization_endpoint: `${PUBLIC_URL}/api/mcp/oauth/authorize`,
      token_endpoint: `${PUBLIC_URL}/api/mcp/oauth/token`,
      registration_endpoint: `${PUBLIC_URL}/api/mcp/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });

    const get = await http().get('/v1/mcp').set('Authorization', 'Bearer ok');
    expect(get.status).toBe(405);
    expect(get.headers.allow).toContain('POST');
    const del = await http().delete('/v1/mcp').set('Authorization', 'Bearer ok');
    expect(del.status).toBe(204);
  });

  it('handles initialize, notifications and a forwarded tool call over POST /v1/mcp', async () => {
    const init = await http()
      .post('/v1/mcp')
      .set('Authorization', 'Bearer exact.token')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(init.status).toBe(200);
    expect(init.body).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'business-os-mcp', version: '1.0.0' },
      },
    });

    const notification = await http()
      .post('/v1/mcp')
      .set('Authorization', 'Bearer exact.token')
      .send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notification.status).toBe(202);
    expect(notification.text).toBe('');

    const whoami = await http()
      .post('/v1/mcp')
      .set('Authorization', 'Bearer exact.token')
      .set('x-entity-id', '11111111-1111-4111-8111-111111111111')
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'bos_whoami', arguments: {} },
      });
    expect(whoami.status).toBe(200);
    expect(
      (whoami.body as { result: { structuredContent: unknown } }).result.structuredContent,
    ).toEqual({
      ok: true,
      status: 200,
      body: { userId: 'user-1' },
    });
    const [url, initCall] = fetchMock.mock.calls.find(
      (call) => call[0] === 'http://127.0.0.1:3123/v1/me',
    ) as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:3123/v1/me');
    expect(initCall.headers).toMatchObject({
      authorization: 'Bearer exact.token',
      'x-entity-id': '11111111-1111-4111-8111-111111111111',
    });
  });

  it('runs dynamic registration, authorize, complete and token through HTTP', async () => {
    const register = await http()
      .post('/v1/mcp/oauth/register')
      .send({
        client_name: 'Integration client',
        redirect_uris: ['http://127.0.0.1:7777/callback'],
        token_endpoint_auth_method: 'none',
      });
    expect(register.status).toBe(201);
    expect(register.headers['cache-control']).toBe('no-store');
    const clientId = (register.body as { client_id: string }).client_id;
    expect(clientId).toBeTruthy();

    const pkce = createPkcePair();
    const authorize = await http()
      .get('/v1/mcp/oauth/authorize')
      .query({
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:7777/callback',
        response_type: 'code',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        state: 'client-state-1',
      })
      .redirects(0);
    expect(authorize.status).toBe(302);
    const upstream = new URL(authorize.headers.location as string);
    expect(`${upstream.origin}${upstream.pathname}`).toBe(`${ISSUER}/oauth/v2/authorize`);
    expect(upstream.searchParams.get('client_id')).toBe(OIDC_CLIENT);
    expect(upstream.searchParams.get('redirect_uri')).toBe(`${PUBLIC_URL}/mcp/callback`);
    const upstreamState = upstream.searchParams.get('state') ?? '';

    const tokenCallsBefore = fetchMock.mock.calls.filter(
      ([url]) => url === `${ISSUER}/oauth/v2/token`,
    ).length;
    const consent = await http()
      .post('/v1/mcp/oauth/complete')
      .send({ code: 'zitadel-code', state: upstreamState });
    expect(consent.status).toBe(200);
    expect(consent.body).toEqual({
      mode: 'consent_required',
      consent: { clientName: 'Integration client', redirectOrigin: 'http://127.0.0.1:7777' },
    });
    expect(fetchMock.mock.calls.filter(([url]) => url === `${ISSUER}/oauth/v2/token`).length).toBe(
      tokenCallsBefore,
    );

    const complete = await http()
      .post('/v1/mcp/oauth/complete')
      .send({ code: 'zitadel-code', state: upstreamState, approve: true });
    expect(complete.status).toBe(200);
    expect(complete.body).toMatchObject({
      mode: 'client_callback',
      user: { sub: 'user-1', name: 'Ada' },
    });
    const callback = new URL((complete.body as { redirectTo: string }).redirectTo);
    expect(callback.searchParams.get('state')).toBe('client-state-1');
    const code = callback.searchParams.get('code') ?? '';

    const token = await http().post('/v1/mcp/oauth/token').type('form').send({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: 'http://127.0.0.1:7777/callback',
      code_verifier: pkce.verifier,
    });
    expect(token.status).toBe(200);
    expect(token.headers['cache-control']).toBe('no-store');
    expect(token.body).toMatchObject({
      access_token: 'zitadel-access',
      token_type: 'Bearer',
      expires_in: 3600,
    });
    expect((token.body as { refresh_token?: string }).refresh_token).toMatch(/^mcp_r_/);

    const replay = await http().post('/v1/mcp/oauth/token').type('form').send({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: 'http://127.0.0.1:7777/callback',
      code_verifier: pkce.verifier,
    });
    expect(replay.status).toBe(400);
    expect(replay.body).toMatchObject({ error: 'invalid_grant' });
  });

  it('renders OAuth errors from registration and authorize as OAuth error JSON', async () => {
    const badRegister = await http()
      .post('/v1/mcp/oauth/register')
      .send({ redirect_uris: ['javascript:alert(1)'] });
    expect(badRegister.status).toBe(400);
    expect(badRegister.body).toMatchObject({ error: 'invalid_redirect_uri' });

    const badAuthorize = await http().get('/v1/mcp/oauth/authorize').query({
      client_id: 'unknown',
      redirect_uri: 'http://127.0.0.1:7777/callback',
      response_type: 'code',
      code_challenge: createPkcePair().challenge,
      code_challenge_method: 'S256',
      state: 's',
    });
    expect(badAuthorize.status).toBe(400);
    expect(badAuthorize.body).toMatchObject({ error: 'invalid_client' });
  });
});
