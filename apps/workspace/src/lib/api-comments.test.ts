import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetEnvForTests } from '@/lib/env';
import type { Session } from '@/lib/session';

import { createComment, editComment, listComments, removeComment } from './api-comments';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const KEY = 'k1';

const session: Session = {
  id: 'A'.repeat(43),
  sub: 'user-1',
  orgId: ID_A,
  orgKind: 'staff',
  roles: ['sales'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const dto = {
  id: ID_A,
  subjectType: 'lead',
  subjectId: ID_B,
  author: { id: ID_B, displayName: 'Dev Founder' },
  body: 'Please check',
  mentions: [],
  attachments: [],
  createdAt: '2026-12-06T05:45:00.000Z',
  editedAt: null,
  removedAt: null,
  removedByName: null,
  canEdit: true,
  canRemove: true,
  version: 1,
};

const fetchMock = vi.fn<typeof fetch>();
const answer = (body: unknown, headers: Record<string, string> = {}): void => {
  fetchMock.mockImplementation(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers })),
  );
};
function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
  const requestInit = init ?? {};
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  return { url: href, init: requestInit, headers: new Headers(requestInit.headers) };
}

beforeEach(() => {
  vi.stubEnv('API_INTERNAL_URL', 'http://api:3001');
  for (const [k, v] of Object.entries({
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'client-123',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'proj-42',
    WORKSPACE_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://valkey.test:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  })) {
    vi.stubEnv(k, v);
  }
  __resetEnvForTests();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('comments client', () => {
  it('A1 calls the four comment routes with keys and parses the answers', async () => {
    answer([dto], { 'x-total-count': '1' });
    const page = await listComments(session, { subjectType: 'lead', subjectId: ID_B, page: 1 });
    expect(page).toEqual({ items: [dto], total: 1 });
    expect(lastCall().url).toBe(
      `http://api:3001/v1/comments?subjectType=lead&subjectId=${ID_B}&page=1`,
    );

    answer(dto);
    const created = await createComment(
      session,
      { subjectType: 'lead', subjectId: ID_B, body: 'Please check', mentionUserIds: [ID_A] },
      KEY,
    );
    expect(created.id).toBe(ID_A);
    let call = lastCall();
    expect(call.url).toBe('http://api:3001/v1/comments');
    expect(call.init.method).toBe('POST');
    expect(call.headers.get('idempotency-key')).toBe('k1');
    expect(JSON.parse(call.init.body as string)).toEqual({
      subjectType: 'lead',
      subjectId: ID_B,
      body: 'Please check',
      mentionUserIds: [ID_A],
    });

    await editComment(
      session,
      ID_A,
      { body: 'Changed', mentionUserIds: [], expectedVersion: 1 },
      'k2',
    );
    call = lastCall();
    expect(call.url).toBe(`http://api:3001/v1/comments/${ID_A}`);
    expect(call.init.method).toBe('PATCH');
    expect(call.headers.get('idempotency-key')).toBe('k2');

    await removeComment(session, ID_A, { reason: 'spam', expectedVersion: 2 }, 'k3');
    call = lastCall();
    expect(call.url).toBe(`http://api:3001/v1/comments/${ID_A}/remove`);
    expect(call.init.method).toBe('POST');
    expect(JSON.parse(call.init.body as string)).toEqual({ reason: 'spam', expectedVersion: 2 });
  });
});
