import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  listApiClients: vi.fn(),
  createApiClient: vi.fn(),
  revokeApiClient: vi.fn(),
}));
vi.mock('@/lib/api-api-clients', () => api);

const { createApiClientAction, revokeApiClientAction } = await import('./actions');
const { CREATE_API_CLIENT_IDLE } = await import('./state');

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const PATH = '/settings/integrations/api-clients';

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

const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    for (const one of Array.isArray(value) ? value : [value]) data.append(key, one);
  }
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('create API client action', () => {
  it('creates a client with the ticked keys, the trimmed name, a 90-day expiry and the form key', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T00:00:00.000Z'));
    api.createApiClient.mockResolvedValue(CREATED);

    const state = await createApiClientAction(
      CREATE_API_CLIENT_IDLE,
      form({
        name: ' Company website ',
        permissionKeys: 'crm.lead.write',
        expiresIn: '90',
        idempotencyKey: KEY,
      }),
    );

    expect(guard.requireSection).toHaveBeenCalledWith('api-clients');
    expect(api.createApiClient).toHaveBeenCalledExactlyOnceWith(
      session,
      {
        name: 'Company website',
        permissionKeys: ['crm.lead.write'],
        expiresAt: '2027-03-05T00:00:00.000Z',
      },
      KEY,
    );
    expect(state).toEqual({
      status: 'ok',
      message: 'Created Company website.',
      token: 'tok_abc',
      clientName: 'Company website',
      clientId: 'company-website@bos',
      tokenUrl: 'https://auth.example.test/oauth/v2/token',
      scope: 'openid urn:zitadel:iam:org:project:id:p1:aud',
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith(PATH);
  });

  it('sends null for No expiry and drops keys that are not public API permissions', async () => {
    api.createApiClient.mockResolvedValue(CREATED);

    await createApiClientAction(
      CREATE_API_CLIENT_IDLE,
      form({
        name: 'Company website',
        permissionKeys: ['crm.lead.write', 'admin.settings.write'],
        expiresIn: 'never',
        idempotencyKey: KEY,
      }),
    );

    expect(api.createApiClient).toHaveBeenCalledExactlyOnceWith(
      session,
      { name: 'Company website', permissionKeys: ['crm.lead.write'], expiresAt: null },
      KEY,
    );
  });

  it('puts each problem under its field and keeps what was typed, without calling the API', async () => {
    const state = await createApiClientAction(
      CREATE_API_CLIENT_IDLE,
      form({ name: '', expiresIn: '7', idempotencyKey: KEY }),
    );

    expect(state.status).toBe('error');
    expect(state.message).toBe('Check the highlighted fields.');
    expect(state.fieldErrors).toEqual({
      name: 'Enter a name.',
      permissionKeys: 'Tick at least one thing this client may do.',
      expiresIn: 'Choose when the token expires.',
    });
    expect(state.fields).toEqual({ name: '', expiresIn: '7' });
    expect(api.createApiClient).not.toHaveBeenCalled();
  });

  it('never returns the token on a failure and never puts it in fields', async () => {
    api.createApiClient.mockRejectedValue(
      new ApiError(409, 'x', {
        error: {
          code: 'conflict',
          message: 'An API client with this name already exists',
          correlationId: 'c',
        },
      }),
    );

    const state = await createApiClientAction(
      CREATE_API_CLIENT_IDLE,
      form({
        name: 'Company website',
        permissionKeys: 'crm.lead.write',
        expiresIn: '90',
        idempotencyKey: KEY,
      }),
    );

    expect(state.status).toBe('error');
    expect(state.message).toBe('An API client with this name already exists');
    expect(state.token).toBeUndefined();
    expect(JSON.stringify(state)).not.toContain('tok');
  });

  it('says what the user may not do on a 403', async () => {
    api.createApiClient.mockRejectedValue(new ApiError(403, 'x', {}));

    const state = await createApiClientAction(
      CREATE_API_CLIENT_IDLE,
      form({
        name: 'Company website',
        permissionKeys: 'crm.lead.write',
        expiresIn: '90',
        idempotencyKey: KEY,
      }),
    );

    expect(state.message).toBe("You don't have permission to create API clients.");
  });
});

describe('revoke API client action', () => {
  it('revokes by id with the given key and names the client', async () => {
    api.revokeApiClient.mockResolvedValue(client({ status: 'revoked' }));

    const state = await revokeApiClientAction(ID, KEY);

    expect(guard.requireSection).toHaveBeenCalledWith('api-clients');
    expect(api.revokeApiClient).toHaveBeenCalledExactlyOnceWith(session, ID, KEY);
    expect(state).toEqual({
      status: 'ok',
      message: 'Revoked Company website. Its token no longer works.',
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith(PATH);
  });

  it('refuses a malformed id without calling the API, and takes a fresh key when none was given', async () => {
    const refused = await revokeApiClientAction('nope');
    expect(refused.message).toBe('That API client could not be found. Reload the page.');
    expect(api.revokeApiClient).not.toHaveBeenCalled();

    api.revokeApiClient.mockResolvedValue(client({ status: 'revoked' }));
    await revokeApiClientAction(ID);
    expect(api.revokeApiClient.mock.calls[0]?.[2]).toMatch(/^[0-9a-f-]{36}$/);
  });
});
