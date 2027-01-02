import { createRequire } from 'node:module';

import type { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { diagOptInOverrideKey } from './activity-policy';
import {
  type BffCookieJar,
  type BffEnv,
  createSessionStore,
  limitsFor,
  type NewSessionData,
  type Session,
  type SessionStore,
  type SessionStoreConfig,
  sessionRef,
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
    cookies: () => Promise.resolve(jar),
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
    });

    const keys = (await redis.keys('*')).filter((key) => key.includes(':sess:'));
    expect(keys).toHaveLength(1);
    expect(keys[0]?.startsWith('ws:sess:')).toBe(true);
    expect(session).not.toBeNull();
    expect(session).not.toHaveProperty('partyId');
  });
});

describe('sessionTimes', () => {
  it('gives start and last-seen times by ref and skips unknown refs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const createdAt = Math.floor(Date.now() / 1000);
    vi.setSystemTime(createdAt * 1000);
    try {
      const workspace = store({
        app: 'workspace',
        sessionCookie: '__Host-bos_session',
        orgKinds: ['staff', 'customer', 'vendor'],
        partyRequired: false,
        limits: limitsFor,
      });
      const id = await workspace.createSession({ ...BASE, orgKind: 'staff' });
      await workspace.setSessionCookie(id);
      vi.setSystemTime((createdAt + 120) * 1000);
      await workspace.getSession();

      const ref = sessionRef(id);
      await expect(workspace.sessionTimes([ref, 'f'.repeat(64), 'bad'])).resolves.toEqual(
        new Map([[ref, { createdAt, lastSeenAt: createdAt + 120 }]]),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('diagnostics binding and opt-in override', () => {
  const TENANT = '11111111-1111-4111-8111-111111111111';
  const ENTITY = '22222222-2222-4222-8222-222222222222';
  const ENTITY_2 = '55555555-5555-4555-8555-555555555555';
  const APP_USER = '33333333-3333-4333-8333-333333333333';

  function workspaceStore(): SessionStore<Session> {
    return store({
      app: 'workspace',
      sessionCookie: '__Host-bos_session',
      orgKinds: ['staff', 'customer', 'vendor'],
      partyRequired: false,
      limits: limitsFor,
    });
  }

  it('applies the API opt-in override without refreshing or sliding the session', async () => {
    const s = workspaceStore();
    const data: NewSessionData = {
      ...BASE,
      orgKind: 'staff',
      diagBinding: { tenantId: TENANT, organizationId: ENTITY, userId: APP_USER, optIn: true },
    };
    const id = await s.createSession(data);
    await s.setSessionCookie(id);
    const before = await s.readForDiagnostics();
    expect(before?.diagBinding?.optIn).toBe(true);

    await redis.set(diagOptInOverrideKey(TENANT, APP_USER), '0');
    const after = await s.readForDiagnostics();
    expect(after?.diagBinding).toEqual({
      tenantId: TENANT,
      organizationId: ENTITY,
      userId: APP_USER,
      optIn: false,
    });
    expect(after?.lastSeenAt).toBe(before?.lastSeenAt);
    expect(redis).toBeDefined();

    await redis.set(diagOptInOverrideKey(TENANT, APP_USER), '1');
    const session = await s.getSession();
    expect(session?.diagBinding?.optIn).toBe(true);
  });

  it('stores a validated binding without sliding lastSeenAt and rejects a wrong subject', async () => {
    const s = workspaceStore();
    const id = await s.createSession({ ...BASE, orgKind: 'staff' });
    await s.setSessionCookie(id);
    const created = await s.getSession();
    expect(created?.diagBinding).toBeUndefined();
    const aliasBefore = created?.diagAlias;

    const binding = {
      tenantId: TENANT,
      organizationId: ENTITY,
      userId: APP_USER,
      optIn: true,
      expiresAtMs: Date.now() + 60_000,
    };
    expect(await s.setDiagBinding(binding, 'other-sub')).toBe(false);
    expect(await s.setDiagBinding(binding, BASE.sub)).toBe(true);

    const updated = await s.getSession();
    expect(updated?.diagBinding).toEqual(binding);
    expect(updated?.lastSeenAt).toBe(created?.lastSeenAt);
    expect(updated?.accessToken).toBe(created?.accessToken);
    expect(updated?.diagAlias).toBe(aliasBefore);

    // Switching the acting legal entity rotates the diagnostic alias so stale tabs revalidate.
    expect(
      await s.setDiagBinding({ ...binding, organizationId: ENTITY_2 }, BASE.sub),
    ).toBe(true);
    const switched = await s.getSession();
    expect(switched?.diagBinding?.organizationId).toBe(ENTITY_2);
    expect(switched?.diagAlias).not.toBe(aliasBefore);
  });

  it('fails closed when the override read fails', async () => {
    const s = workspaceStore();
    const id = await s.createSession({
      ...BASE,
      orgKind: 'staff',
      diagBinding: { tenantId: TENANT, organizationId: ENTITY, userId: APP_USER, optIn: true },
    });
    await s.setSessionCookie(id);
    redis.get = vi.fn(async () => {
      throw new Error('down');
    });
    await expect(s.readForDiagnostics()).rejects.toThrow();
  });
});
