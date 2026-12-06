import { createRequire } from 'node:module';

import type { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type BffCookieJar,
  type BffEnv,
  createSessionStore,
  limitsFor,
  type NewSessionData,
  type Session,
  type SessionStore,
  type SessionStoreConfig,
  standardLimits,
} from './session-store';

// ioredis-mock ships no types this package can reach, so it is loaded through require and typed as the client it imitates.
const RedisMock = createRequire(import.meta.url)('ioredis-mock') as new () => Redis;

const ENC_KEY = Buffer.alloc(32, 9);

/** The session env of the portal's session test (apps/portal/src/lib/session.test.ts), plus the keys BffEnv names. */
const TEST_ENV: BffEnv = {
  OIDC_ISSUER: 'https://auth.test',
  OIDC_CLIENT_ID: 'client-123',
  OIDC_CLIENT_SECRET: 'client-secret',
  OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
  OIDC_AUDIENCE: 'proj-42',
  VALKEY_URL: 'redis://valkey.test:6379',
  OIDC_STATE_VALKEY_URL: 'redis://valkey-oidc.test:6379',
  SESSION_ENC_KEY: ENC_KEY.toString('base64'),
  SESSION_ENC_KEY_ID: 'k1',
};

const PARTY_ID = '00000000-0000-4000-8000-000000000003';

const BASE = {
  sub: 'user-1',
  orgId: '00000000-0000-4000-8000-000000000002',
  roles: ['member'],
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  accessExp: Math.floor(Date.now() / 1000) + 30 * 86400,
};

/** A request cookie store that keeps what is set, as Next's does within one request. */
function memoryJar(): BffCookieJar {
  const values = new Map<string, string>();
  return {
    get: (name) => (values.has(name) ? { value: values.get(name) as string } : undefined),
    set: (name, value) => {
      values.set(name, value);
    },
  };
}

let redis: Redis;
let jar: BffCookieJar;

function store(
  overrides: Pick<
    SessionStoreConfig,
    'app' | 'sessionCookie' | 'orgKinds' | 'partyRequired' | 'limits'
  >,
): SessionStore<Session> {
  const created = createSessionStore({
    cookies: async () => jar,
    cache: (fn) => fn,
    env: () => TEST_ENV,
    refreshTokens: vi.fn(),
    unavailableError: class extends Error {},
    ...overrides,
  });
  created.__setRedisForTests(redis);
  return created;
}

/** Stores `data`, puts the new id in the jar and reads the session back. */
async function roundTrip(s: SessionStore<Session>, data: NewSessionData): Promise<Session | null> {
  const id = await s.createSession(data);
  await s.setSessionCookie(id);
  return s.getSession();
}

beforeEach(async () => {
  redis = new RedisMock();
  await redis.flushall();
  jar = memoryJar();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createSessionStore', () => {
  it('refuses a portal record without a party id, and a staff record, as no session', async () => {
    const portal = store({
      app: 'portal',
      sessionCookie: '__Host-bos_portal_session',
      orgKinds: ['customer', 'vendor'],
      partyRequired: true,
      limits: standardLimits,
    });

    expect(await roundTrip(portal, { ...BASE, orgKind: 'customer' })).toBeNull();
    expect(await roundTrip(portal, { ...BASE, orgKind: 'staff', partyId: PARTY_ID })).toBeNull();

    const session = await roundTrip(portal, { ...BASE, orgKind: 'customer', partyId: PARTY_ID });
    expect(session?.partyId).toBe(PARTY_ID);
    expect(session?.orgKind).toBe('customer');
  });

  it('stores a staff record under ws: and never a party id', async () => {
    const workspace = store({
      app: 'workspace',
      sessionCookie: '__Host-bos_session',
      orgKinds: ['staff', 'customer', 'vendor'],
      partyRequired: false,
      limits: limitsFor,
    });

    const session = await roundTrip(workspace, {
      ...BASE,
      orgKind: 'staff',
      partyId: 'x',
    } as NewSessionData);

    const keys = (await redis.keys('*')).filter((key) => key.includes(':sess:'));
    expect(keys).toHaveLength(1);
    expect(keys[0]?.startsWith('ws:sess:')).toBe(true);
    expect(session).not.toBeNull();
    expect(session).not.toHaveProperty('partyId');
  });
});
