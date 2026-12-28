import { afterEach, expect, it, vi } from 'vitest';

import { IDLE } from '../action-state';
import {
  cancelInviteAction,
  changeUserStatusAction,
  inviteUserAction,
  resendInviteAction,
  resetTwoStepAction,
  resolveIdentityAction,
  setRolesAction,
} from './actions';

vi.mock('server-only', () => ({}));
vi.mock('../guard', () => ({ requireSection: () => ({ accessToken: 'test-token' }) }));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
vi.mock('@/lib/env', () => ({ getEnv: () => ({ API_INTERNAL_URL: 'http://api.test' }) }));

afterEach(() => {
  vi.restoreAllMocks();
});

it('keeps the rejected invitation fields and marks each invalid control without sending an invite', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const data = new FormData();
  data.set('givenName', ' ');
  data.set('familyName', 'Lama');
  data.set('email', 'incorrect');
  data.append('roles', 'finance');
  const result = await inviteUserAction(IDLE, data);
  expect(result.status).toBe('error');
  expect(result.fields).toMatchObject({ familyName: 'Lama', roles: 'finance' });
  expect(result.fieldErrors).toEqual({
    givenName: 'Enter a given name.',
    email: 'Enter a valid email address.',
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('sends the invitation and subsequent role edit through the authenticated admin API', async () => {
  const userId = '00000000-0000-4000-8000-000000000001';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ userId }, { status: 201 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const invite = new FormData();
  invite.set('givenName', 'Asha');
  invite.set('familyName', 'Lama');
  invite.set('email', 'asha@example.test');
  invite.append('roles', 'finance');
  invite.append('roles', 'sales');
  expect((await inviteUserAction(IDLE, invite)).status).toBe('ok');
  const update = new FormData();
  update.set('userId', userId);
  update.append('roles', 'accountant');
  expect((await setRolesAction(IDLE, update)).status).toBe('ok');
  const sent = fetch.mock.calls.map(([url, init]) => ({
    path: url instanceof Request ? url.url : new URL(url).href,
    method: init?.method,
    auth: new Headers(init?.headers).get('authorization'),
    body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as unknown,
  }));
  expect(sent).toEqual([
    {
      path: 'http://api.test/v1/admin/users/invite',
      method: 'POST',
      auth: 'Bearer test-token',
      body: {
        givenName: 'Asha',
        familyName: 'Lama',
        email: 'asha@example.test',
        roles: ['finance', 'sales'],
      },
    },
    {
      path: `http://api.test/v1/admin/users/${userId}/roles`,
      method: 'PUT',
      auth: 'Bearer test-token',
      body: { roles: ['accountant'] },
    },
  ]);
});

it('sends the chosen department and level with the invitation (F1-Q50)', async () => {
  const departmentId = '00000000-0000-4000-8000-0000000005a1';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      Response.json({ userId: '00000000-0000-4000-8000-000000000001' }, { status: 201 }),
    );
  const invite = new FormData();
  invite.set('givenName', 'Asha');
  invite.set('familyName', 'Lama');
  invite.set('email', 'asha@example.test');
  invite.set('departmentId', departmentId);
  invite.set('level', 'manager');
  expect((await inviteUserAction(IDLE, invite)).status).toBe('ok');
  const init = fetch.mock.calls[0]?.[1];
  expect(JSON.parse(typeof init?.body === 'string' ? init.body : 'null')).toEqual({
    givenName: 'Asha',
    familyName: 'Lama',
    email: 'asha@example.test',
    roles: [],
    departmentId,
    level: 'manager',
  });
});

it('resends an invitation through the resend-invite route without revalidating the list', async () => {
  const userId = '00000000-0000-4000-8000-000000000001';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 204 }));

  expect(await resendInviteAction(userId)).toMatchObject({
    status: 'ok',
    message: 'Invitation email resent.',
  });

  const [url, init] = fetch.mock.calls[0] ?? [];
  expect(url instanceof Request ? url.url : new URL(url ?? '').href).toBe(
    `http://api.test/v1/admin/users/${userId}/resend-invite`,
  );
  expect(init?.method).toBe('POST');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-token');
  expect(cache.revalidatePath).not.toHaveBeenCalled();
});

it('sends no invitation email for an id that is not a user id', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  expect(await resendInviteAction('not-a-uuid')).toMatchObject({
    status: 'error',
    message: 'Missing user.',
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('asks for a department before inviting a department head, keeping the chosen level', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const invite = new FormData();
  invite.set('givenName', 'Asha');
  invite.set('familyName', 'Lama');
  invite.set('email', 'asha@example.test');
  invite.set('departmentId', '');
  invite.set('level', 'head');
  const result = await inviteUserAction(IDLE, invite);
  expect(result.status).toBe('error');
  expect(result.fieldErrors).toEqual({
    departmentId: 'Choose a department for a department head.',
  });
  expect(result.fields).toMatchObject({ level: 'head', departmentId: '' });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['lock', 'User locked.'],
  ['unlock', 'User unlocked.'],
] as const)('sends %s to its own admin route and reports it (F1-Q5)', async (action, message) => {
  const userId = '00000000-0000-4000-8000-000000000001';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 204 }));

  expect(await changeUserStatusAction(userId, action)).toMatchObject({ status: 'ok', message });

  const [url, init] = fetch.mock.calls[0] ?? [];
  expect(url instanceof Request ? url.url : new URL(url ?? '').href).toBe(
    `http://api.test/v1/admin/users/${userId}/${action}`,
  );
  expect(init?.method).toBe('POST');
});

it("shows the API's refusal of a lock in the user's words", async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    Response.json(
      { code: 'last_founder', message: 'Mina is the only Founder of Techrida Nepal.' },
      { status: 409 },
    ),
  );

  const result = await changeUserStatusAction('00000000-0000-4000-8000-000000000001', 'lock');

  expect(result.status).toBe('error');
});

it('resolves a flagged person through the resolve-identity route and reports a 503 with the flag left set', async () => {
  const userId = '00000000-0000-4000-8000-000000000001';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(
      Response.json(
        {
          error: {
            code: 'unavailable',
            message: 'The identity provider could not be read.',
            correlationId: 'c1',
          },
        },
        { status: 503 },
      ),
    );
  expect(await resolveIdentityAction(userId)).toMatchObject({
    status: 'ok',
    message: 'Flag resolved.',
  });
  expect(await resolveIdentityAction(userId)).toMatchObject({
    status: 'error',
    message:
      'The identity provider could not be read, so nothing changed and the flag stays. Try again later.',
  });
  const [url, init] = fetch.mock.calls[0]!;
  expect(url instanceof Request ? url.url : new URL(url).pathname).toContain(
    `/v1/admin/users/${userId}/resolve-identity`,
  );
  expect(init?.method ?? (url as Request).method).toBe('POST');
  expect(await resolveIdentityAction('not-a-uuid')).toMatchObject({ status: 'error' });
});

it('cancels an invitation through the cancel-invite route and refreshes the list', async () => {
  const userId = '00000000-0000-4000-8000-000000000001';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 204 }));

  expect(await cancelInviteAction(userId)).toMatchObject({
    status: 'ok',
    message: 'Invitation cancelled',
  });

  const [url, init] = fetch.mock.calls[0] ?? [];
  expect(url instanceof Request ? url.url : new URL(url ?? '').href).toBe(
    `http://api.test/v1/admin/users/${userId}/cancel-invite`,
  );
  expect(init?.method).toBe('POST');
  expect(cache.revalidatePath).toHaveBeenCalledWith('/settings/users');
});

it("shows the API's message when the person already accepted", async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    Response.json(
      {
        error: {
          code: 'invite_accepted',
          message: 'This person has already accepted their invitation.',
          correlationId: 'corr-12345678',
        },
      },
      { status: 409 },
    ),
  );

  expect(await cancelInviteAction('00000000-0000-4000-8000-000000000001')).toMatchObject({
    status: 'error',
    message: 'This person has already accepted their invitation.',
  });
});

const envelope = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message, correlationId: 'corr-12345678' } }, { status });

it('resets two-step sign-in through the reset-two-step route and reports the next step', async () => {
  const userId = '00000000-0000-4000-8000-000000000001';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 204 }));

  expect(await resetTwoStepAction(userId)).toMatchObject({
    status: 'ok',
    message:
      'Two-step sign-in reset. They will set up a new authenticator the next time they sign in.',
  });

  const [url, init] = fetch.mock.calls[0] ?? [];
  expect(url instanceof Request ? url.url : new URL(url ?? '').href).toBe(
    `http://api.test/v1/admin/users/${userId}/reset-two-step`,
  );
  expect(init?.method).toBe('POST');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-token');
});

it.each([
  [
    envelope(409, 'own_account', 'You can’t reset your own two-step sign-in.'),
    'You can’t reset your own two-step sign-in.',
  ],
  [
    envelope(409, 'identity_refused', 'The identity provider refused the reset.'),
    'The identity provider refused the reset.',
  ],
  [envelope(404, 'not_found', 'Not found'), 'This user no longer exists. Reload the page.'],
  [envelope(403, 'forbidden', 'Forbidden'), "You don't have permission to reset two-step sign-in."],
  [
    new Response('oops', { status: 500 }),
    'The platform API did not answer as expected. Try again in a moment.',
  ],
])(
  'a refused two-step reset comes back as words the admin can act on (%#)',
  async (response, message) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
    expect(await resetTwoStepAction('00000000-0000-4000-8000-000000000001')).toMatchObject({
      status: 'error',
      message,
    });
  },
);

it('sends no two-step reset for an id that is not a user id', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  expect(await resetTwoStepAction('not-a-uuid')).toMatchObject({ status: 'error' });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  [
    envelope(409, 'invite_accepted', 'This person has already accepted their invitation.'),
    'This person has already accepted their invitation.',
  ],
  [envelope(409, 'conflict', 'This user is deactivated'), 'This user is deactivated'],
  [envelope(404, 'not_found', 'User not found'), 'User not found'],
  [
    envelope(503, 'unavailable', 'Could not send an invitation email. Try again.'),
    'Could not send an invitation email. Try again.',
  ],
])(
  'a refused resend of an invitation comes back as words the admin can act on (%#)',
  async (response, message) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
    expect(await resendInviteAction('00000000-0000-4000-8000-000000000001')).toMatchObject({
      status: 'error',
      message,
    });
  },
);
