import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, apiFetch } from './api';
import { createApiClient, listApiClients, revokeApiClient } from './api-api-clients';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const session = { roles: ['founder'] } as Session;

const client = (over: Record<string, unknown> = {}) => ({
  id: ID,
  name: 'Company website',
  permissionKeys: ['crm.lead.write'],
  status: 'active',
  expiresAt: '2027-03-01T00:00:00.000Z',
  lastUsedAt: null,
  requestsPerMinute: 60,
  requestsPerDay: 10000,
  createdAt: '2026-12-01T00:00:00.000Z',
  revokedAt: null,
  ...over,
});

const CREATED = {
  client: client(),
  clientId: 'company-website@bos',
  token: 'tok_abc',
  tokenUrl: 'https://auth.example.test/oauth/v2/token',
  scope: 'openid urn:zitadel:iam:org:project:id:p1:aud',
};

const reply = (body: unknown, status = 200) =>
  vi
    .mocked(apiFetch)
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

beforeEach(() => vi.clearAllMocks());

describe('API clients client', () => {
  it('lists API clients from the items envelope', async () => {
    reply({ items: [client()] });
    expect(await listApiClients(session)).toEqual([client()]);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(session, '/v1/api-clients', undefined);
  });

  it('creates a client with POST, the JSON body and the idempotency key, and returns the token', async () => {
    reply(CREATED, 201);
    const body = { name: 'Company website', permissionKeys: ['crm.lead.write'], expiresAt: null };
    expect(await createApiClient(session, body, KEY)).toEqual(CREATED);
    expect(apiFetch).toHaveBeenCalledOnce();
    const [, path, init] = vi.mocked(apiFetch).mock.calls[0]!;
    expect(path).toBe('/v1/api-clients');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('idempotency-key')).toBe(KEY);
    expect(init?.body).toBe(JSON.stringify(body));
  });

  it('revokes with POST on the encoded id and the key, with no body', async () => {
    const revoked = client({ status: 'revoked', revokedAt: '2026-12-05T00:00:00.000Z' });
    reply(revoked);
    expect(await revokeApiClient(session, ID, KEY)).toEqual(revoked);
    expect(apiFetch).toHaveBeenCalledOnce();
    const [, path, init] = vi.mocked(apiFetch).mock.calls[0]!;
    expect(path).toBe('/v1/api-clients/' + ID + '/revoke');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('idempotency-key')).toBe(KEY);
    expect(init?.body).toBeUndefined();
  });

  it('fails with 502 when the answer has no token or a bad row', async () => {
    const body = { name: 'Company website', permissionKeys: ['crm.lead.write'], expiresAt: null };
    // JSON drops an undefined field, so the second answer arrives with no tokenUrl at all.
    for (const answer of [{ client: client() }, { ...CREATED, tokenUrl: undefined }]) {
      reply(answer, 201);
      const error = await createApiClient(session, body, KEY).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(502);
      expect((error as ApiError).message).not.toContain('tok');
    }
  });
});
