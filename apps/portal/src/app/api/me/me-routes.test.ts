import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from '@/lib/api';
import type { Session } from '@/lib/session';

import * as profile from './profile/route';
import * as name from './profile/name/route';
import * as security from './security/route';
import * as password from './security/password/route';
import * as passwordLink from './security/password-link/route';
import * as app from './security/authenticator-app/route';
import * as verify from './security/authenticator-app/verify/route';
import * as passkey from './security/passkeys/[id]/route';
import * as securityKey from './security/security-keys/[id]/route';
import * as addKey from './security/add-key/[kind]/route';
import { SessionUnavailableError } from '@/lib/session-unavailable';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: vi.fn(),
}));
const getSession = vi.fn<() => Promise<Session | null>>();
const peekSession = vi.fn<(id: string) => Promise<{ idToken?: string } | null>>();
vi.mock('@/lib/session', () => ({
  getSession: () => getSession(),
  peekSession: (id: string) => peekSession(id),
}));
vi.mock('@/lib/env', () => ({
  getEnv: () => ({ PORTAL_PUBLIC_URL: 'https://app.test', OIDC_ISSUER: 'https://auth.test' }),
}));

const fetchMock = vi.mocked(apiFetch);
const USER = '11111111-1111-4111-8111-111111111111';
const customer = { id: 'S'.repeat(43), orgKind: 'customer', accessToken: 'test-token' } as Session;
const vendor = { id: 'V'.repeat(43), orgKind: 'vendor', accessToken: 'vendor-token' } as Session;
const session = customer;
const ID_TOKEN = 'eyJ.id-token.sig';

const PROFILE = {
  id: USER,
  givenName: 'Penny',
  familyName: 'Pincher',
  displayName: 'Penny Pincher',
  avatarDocumentId: null,
  roles: ['customer_admin'],
  canEditName: true,
  picture: 'editable',
};
const SECURITY = {
  hasPassword: true,
  authenticatorApp: false,
  authenticatorAppRemovable: false,
  passkeys: [{ id: 'pk-1', name: 'Laptop', removable: true }],
  securityKeys: [],
  policy: {
    forceMfa: true,
    authenticatorAppAllowed: true,
    securityKeysAllowed: true,
    passkeysAllowed: true,
  },
};
const SECRET = 'JBSWY3DPEHPK3PXP';
const SETUP = { uri: `otpauth://totp/BOS:penny?secret=${SECRET}`, secret: SECRET };

const reply = (body: unknown, status = 200) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });
const apiError = (status: number, code: string, message = 'internal detail pg://x') =>
  reply({ error: { code, message, correlationId: 'c-1' } }, status);

function request(method: string, body?: unknown, origin = 'https://app.test') {
  return new Request('https://app.test/api/me', {
    method,
    headers: { origin, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });
const kindParams = (kind: string) => ({ params: Promise.resolve({ kind }) });

function sent(index = 0) {
  const [, path, init] = fetchMock.mock.calls[index] ?? [];
  const headers = new Headers(init?.headers);
  return {
    path,
    method: init?.method ?? 'GET',
    idToken: headers.get('x-bos-id-token'),
    body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
  };
}

beforeEach(() => {
  getSession.mockReset().mockResolvedValue(session);
  peekSession.mockReset().mockResolvedValue({ idToken: ID_TOKEN });
  fetchMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('reads', () => {
  it('passes the profile and the security summary through as the contracts shape them', async () => {
    fetchMock.mockResolvedValueOnce(reply(PROFILE)).mockResolvedValueOnce(reply(SECURITY));
    const p = await profile.GET();
    expect(p.status).toBe(200);
    expect(p.headers.get('cache-control')).toBe('no-store');
    expect(await p.json()).toEqual(PROFILE);
    const s = await security.GET();
    expect(await s.json()).toEqual(SECURITY);
    expect(sent(0)).toMatchObject({ path: '/v1/me/profile', method: 'GET', idToken: null });
    expect(sent(1)).toMatchObject({ path: '/v1/me/security', method: 'GET', idToken: null });
  });

  // Customers and vendors both have a profile; each call carries only the caller's own token.
  it('serves a vendor the same way, with the vendor session', async () => {
    getSession.mockResolvedValue(vendor);
    fetchMock.mockResolvedValueOnce(reply({ ...PROFILE, roles: ['vendor_user'] }));
    const p = await profile.GET();
    expect(p.status).toBe(200);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(vendor);
  });

  it('answers 503 with no-store when the session store cannot say who is signed in', async () => {
    getSession.mockRejectedValueOnce(new SessionUnavailableError());
    const res = await security.GET();
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 502 when the API drifts from the contract, and 401 without a session', async () => {
    fetchMock.mockResolvedValueOnce(reply({ ...PROFILE, picture: 'sometimes' }));
    expect((await profile.GET()).status).toBe(502);
    getSession.mockResolvedValueOnce(null);
    expect((await security.GET()).status).toBe(401);
  });
});

describe('every change', () => {
  const changes: Array<[string, () => Promise<Response>]> = [
    [
      'name',
      () => name.PUT(request('PUT', { givenName: 'A', familyName: 'B' }, 'https://evil.test')),
    ],
    [
      'password',
      () =>
        password.POST(
          request('POST', { currentPassword: 'a', newPassword: 'b' }, 'https://evil.test'),
        ),
    ],
    ['password link', () => passwordLink.POST(request('POST', undefined, 'https://evil.test'))],
    ['start app', () => app.POST(request('POST', { replace: false }, 'https://evil.test'))],
    ['remove app', () => app.DELETE(request('DELETE', undefined, 'https://evil.test'))],
    ['verify app', () => verify.POST(request('POST', { code: '123456' }, 'https://evil.test'))],
    [
      'remove passkey',
      () => passkey.DELETE(request('DELETE', undefined, 'https://evil.test'), idParams('pk-1')),
    ],
    [
      'remove key',
      () =>
        securityKey.DELETE(request('DELETE', undefined, 'https://evil.test'), idParams('u2f-1')),
    ],
    [
      'add key link',
      () => addKey.POST(request('POST', undefined, 'https://evil.test'), kindParams('passkey')),
    ],
  ];

  it.each(changes)(
    'refuses a %s request from another origin before reading the session',
    async (_label, run) => {
      expect((await run()).status).toBe(403);
      expect(getSession).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe('name', () => {
  it('sends the trimmed name and answers the new profile', async () => {
    fetchMock.mockResolvedValueOnce(reply({ ...PROFILE, givenName: 'Penny' }));
    const res = await name.PUT(request('PUT', { givenName: ' Penny ', familyName: 'Moneyworth' }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { givenName: string }).givenName).toBe('Penny');
    expect(sent()).toMatchObject({
      path: '/v1/me/profile/name',
      method: 'PUT',
      body: { givenName: 'Penny', familyName: 'Moneyworth' },
      idToken: null,
    });
  });

  it('refuses an empty part or bad JSON without calling the API', async () => {
    expect((await name.PUT(request('PUT', { givenName: ' ', familyName: 'B' }))).status).toBe(400);
    expect((await name.PUT(request('PUT', '{'))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('turns profile_locked into its code and our own words', async () => {
    fetchMock.mockResolvedValueOnce(apiError(403, 'profile_locked'));
    const res = await name.PUT(request('PUT', { givenName: 'A', familyName: 'B' }));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('profile_locked');
    expect(body.error.message).not.toContain('pg://');
  });
});

describe('password', () => {
  it('sends the passwords and answers 204, with no ID token', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const res = await password.POST(
      request('POST', { currentPassword: 'old', newPassword: 'new' }),
    );
    expect(res.status).toBe(204);
    expect(sent()).toMatchObject({
      path: '/v1/me/security/password',
      method: 'POST',
      body: { currentPassword: 'old', newPassword: 'new' },
      idToken: null,
    });
  });

  it('keeps current_password_wrong and password_policy codes for the inline error', async () => {
    fetchMock.mockResolvedValueOnce(apiError(400, 'current_password_wrong'));
    const wrong = await password.POST(request('POST', { currentPassword: 'x', newPassword: 'y' }));
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: { code: string } }).error.code).toBe(
      'current_password_wrong',
    );
    fetchMock.mockResolvedValueOnce(
      apiError(400, 'password_policy', 'Use at least 12 characters.'),
    );
    const weak = await password.POST(request('POST', { currentPassword: 'x', newPassword: 'y' }));
    const body = (await weak.json()) as { error: { code: string; message: string } };
    expect(body.error).toMatchObject({
      code: 'password_policy',
      message: 'Use at least 12 characters.',
    });
  });

  it('keeps no_password for a person with no password, in our own words', async () => {
    fetchMock.mockResolvedValueOnce(apiError(409, 'no_password'));
    const res = await password.POST(request('POST', { currentPassword: 'x', newPassword: 'y' }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: unknown }).error).toEqual({
      code: 'no_password',
      message: "You don't have a password yet. Use 'Set a password' to get a link by email.",
    });
  });

  it('never echoes the passwords in a refusal', async () => {
    fetchMock.mockResolvedValueOnce(
      reply({ error: { code: 'x', message: 'boom', correlationId: 'c' } }, 500),
    );
    const res = await password.POST(
      request('POST', { currentPassword: 'hunter2-old', newPassword: 'hunter2-new' }),
    );
    const text = await res.text();
    expect(text).not.toContain('hunter2');
  });

  it('sends a set-password link with no body', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await passwordLink.POST(request('POST'))).status).toBe(204);
    expect(sent()).toMatchObject({ path: '/v1/me/security/password-link', method: 'POST' });
  });
});

describe('authenticator app', () => {
  it('starts with the ID token for the recent-sign-in check and answers the setup', async () => {
    fetchMock.mockResolvedValueOnce(reply(SETUP));
    const res = await app.POST(request('POST', { replace: true }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual(SETUP);
    expect(sent()).toMatchObject({
      path: '/v1/me/security/authenticator-app',
      method: 'POST',
      body: { replace: true },
      idToken: ID_TOKEN,
    });
    expect(peekSession).toHaveBeenCalledWith(session.id);
  });

  it('answers step_up_required as its own code so the browser can send the person to sign in again', async () => {
    fetchMock.mockResolvedValueOnce(apiError(401, 'step_up_required'));
    const res = await app.POST(request('POST', { replace: false }));
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('step_up_required');
  });

  it('leaves the header out when the session has no ID token', async () => {
    peekSession.mockResolvedValueOnce({});
    fetchMock.mockResolvedValueOnce(apiError(401, 'step_up_required'));
    await app.POST(request('POST', { replace: false }));
    expect(sent().idToken).toBeNull();
  });

  it('answers 503 when the session store cannot hand out the ID token', async () => {
    peekSession.mockRejectedValueOnce(Object.assign(new Error('READONLY'), { name: 'ReplyError' }));
    const res = await app.POST(request('POST', { replace: false }));
    expect(res.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the secret out of a malformed answer', async () => {
    fetchMock.mockResolvedValueOnce(reply({ uri: SETUP.uri }));
    const res = await app.POST(request('POST', { replace: false }));
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(SECRET);
  });

  it('verifies a 6-digit code and refuses anything else locally', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await verify.POST(request('POST', { code: '123456' }))).status).toBe(204);
    expect(sent()).toMatchObject({
      path: '/v1/me/security/authenticator-app/verify',
      body: { code: '123456' },
    });
    expect((await verify.POST(request('POST', { code: '12345a' }))).status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('marks a code the API refused as code_wrong', async () => {
    fetchMock.mockResolvedValueOnce(apiError(400, 'validation_failed'));
    const res = await verify.POST(request('POST', { code: '000000' }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('code_wrong');
  });

  it('removes with the ID token and keeps last_second_factor', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await app.DELETE(request('DELETE'))).status).toBe(204);
    expect(sent()).toMatchObject({
      path: '/v1/me/security/authenticator-app',
      method: 'DELETE',
      idToken: ID_TOKEN,
    });
    fetchMock.mockResolvedValueOnce(apiError(409, 'last_second_factor'));
    const res = await app.DELETE(request('DELETE'));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'last_second_factor',
    );
  });
});

describe('another change still running', () => {
  const busy = () => apiError(409, 'change_in_progress');

  it('reads a bare 409 conflict on a plain start as an app that already exists', async () => {
    fetchMock.mockResolvedValueOnce(apiError(409, 'conflict', 'x'));
    const res = await app.POST(request('POST', { replace: false }));
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('app_exists');
  });

  it('keeps change_in_progress on any route, in our own words', async () => {
    fetchMock
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(busy());
    for (const res of [
      await app.POST(request('POST', { replace: false })),
      await app.POST(request('POST', { replace: true })),
      await app.DELETE(request('DELETE')),
      await passkey.DELETE(request('DELETE'), idParams('pk-1')),
    ]) {
      expect(res.status).toBe(409);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error).toEqual({
        code: 'change_in_progress',
        message: 'Another change to your sign-in methods is still running. Try again in a moment.',
      });
    }
  });

  it('no longer guesses from the route: a bare 409 on a replace or a removal stays a plain conflict', async () => {
    fetchMock
      .mockResolvedValueOnce(apiError(409, 'conflict'))
      .mockResolvedValueOnce(apiError(409, 'conflict'));
    for (const res of [
      await app.POST(request('POST', { replace: true })),
      await app.DELETE(request('DELETE')),
    ]) {
      expect(res.status).toBe(409);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).not.toBe('busy');
      expect(body.error.code).not.toBe('app_exists');
    }
  });
});

describe('passkeys and security keys', () => {
  it('removes one by its encoded id with the ID token', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await passkey.DELETE(request('DELETE'), idParams('a/../b'))).status).toBe(204);
    expect((await securityKey.DELETE(request('DELETE'), idParams('u2f-1'))).status).toBe(204);
    expect(sent(0)).toMatchObject({
      path: '/v1/me/security/passkeys/a%2F..%2Fb',
      method: 'DELETE',
      idToken: ID_TOKEN,
    });
    expect(sent(1)).toMatchObject({
      path: '/v1/me/security/security-keys/u2f-1',
      method: 'DELETE',
      idToken: ID_TOKEN,
    });
  });

  it('never follows a redirect with the ID token on it', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await passkey.DELETE(request('DELETE'), idParams('pk-1'));
    await app.DELETE(request('DELETE'));
    for (const [, , init] of fetchMock.mock.calls) expect(init?.redirect).toBe('error');
  });

  it('keeps last_sign_in_method for the last passkey', async () => {
    fetchMock.mockResolvedValueOnce(apiError(409, 'last_sign_in_method'));
    const res = await passkey.DELETE(request('DELETE'), idParams('pk-1'));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'last_sign_in_method',
    );
  });
});

describe('adding a passkey or security key', () => {
  const LINK = { url: 'https://auth.test/ui/v2/login/passkey/set?loginName=penny' };

  it('asks the API for the sign-in host page with the ID token, for either kind', async () => {
    fetchMock.mockResolvedValueOnce(reply(LINK)).mockResolvedValueOnce(reply(LINK));
    const res = await addKey.POST(request('POST'), kindParams('passkey'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual(LINK);
    expect(sent(0)).toMatchObject({
      path: '/v1/me/security/add-key/passkey',
      method: 'POST',
      idToken: ID_TOKEN,
    });
    await addKey.POST(request('POST'), kindParams('security_key'));
    expect(sent(1)).toMatchObject({ path: '/v1/me/security/add-key/security_key' });
  });

  it('refuses an unknown kind without calling the API', async () => {
    expect((await addKey.POST(request('POST'), kindParams('../password'))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps step_up_required and method_not_allowed', async () => {
    fetchMock
      .mockResolvedValueOnce(apiError(401, 'step_up_required'))
      .mockResolvedValueOnce(apiError(403, 'method_not_allowed'));
    const stepUp = await addKey.POST(request('POST'), kindParams('passkey'));
    expect(stepUp.status).toBe(401);
    expect(((await stepUp.json()) as { error: { code: string } }).error.code).toBe(
      'step_up_required',
    );
    const refused = await addKey.POST(request('POST'), kindParams('security_key'));
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      'method_not_allowed',
    );
  });

  it.each([
    ['not a URL', 'not a url'],
    ['plain http', 'http://auth.test/ui/v2/login/passkey/set'],
    ['another host', 'https://evil.test/ui/v2/login/passkey/set'],
    ['the sign-in host on another port', 'https://auth.test:8443/ui/v2/login/passkey/set'],
  ])('answers 502, never the link, for %s', async (_label, url) => {
    fetchMock.mockResolvedValueOnce(reply({ url }));
    const res = await addKey.POST(request('POST'), kindParams('passkey'));
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(url);
  });
});
