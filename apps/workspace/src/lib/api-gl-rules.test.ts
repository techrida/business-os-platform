import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from './session';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn<(session: Session, path: string, init?: RequestInit) => Promise<Response>>(),
}));
vi.mock('./api', () => ({
  apiFetch: mocks.apiFetch,
  ApiError: class ApiError extends Error {},
  readBody: (response: Response) => response.json(),
}));

import {
  createRuleSet,
  getRuleSet,
  listPostingEvents,
  listRuleSets,
  previewPosting,
  saveRules,
  submitRuleSet,
} from './api-gl-rules';

const ID = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';
const session: Session = {
  id: 'A'.repeat(43),
  sub: 'user-1',
  orgId: ID,
  orgKind: 'staff',
  roles: ['finance'],
  accessToken: 'test-token',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const set = {
  id: ID,
  version: 1,
  status: 'draft',
  effectiveFrom: null,
  isExample: false,
  signoffId: null,
  approvalRequestId: null,
  createdBy: USER,
  submittedAt: null,
  activatedAt: null,
  retiredAt: null,
  rowVersion: 1,
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
  ruleCount: 0,
};
const detail = { ...set, rules: [] };

beforeEach(() => {
  mocks.apiFetch.mockImplementation((_session, path, init) => {
    const pathname = String(path);
    const body =
      pathname === '/v1/gl/rule-sets' && init?.method === undefined
        ? []
        : pathname === '/v1/gl/rule-sets'
          ? detail
          : pathname === `/v1/gl/rule-sets/${ID}/submit`
            ? set
            : pathname === '/v1/gl/posting-preview'
              ? { ok: false, code: 'NO_RULE', detail: {}, reason: 'No rule' }
              : pathname.startsWith('/v1/gl/posting-events')
                ? []
                : detail;
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
});

afterEach(() => mocks.apiFetch.mockReset());

describe('posting rules API client', () => {
  it('calls each rules route with its method, path and key', async () => {
    await listRuleSets(session);
    await getRuleSet(session, ID);
    await createRuleSet(session, { from: 'template' }, KEY);
    await saveRules(session, ID, { expectedVersion: 1, rules: [] }, KEY);
    await submitRuleSet(session, ID, { expectedVersion: 1, effectiveFrom: '2026-12-15' }, KEY);
    await previewPosting(session, { postingEventId: ID, ruleSetId: ID }, KEY);
    await listPostingEvents(session, { eventType: 'invoice_issued', q: 'INV' });

    expect(
      mocks.apiFetch.mock.calls.map(([, path, init]) => [path, init?.method ?? 'GET']),
    ).toEqual([
      ['/v1/gl/rule-sets', 'GET'],
      [`/v1/gl/rule-sets/${ID}`, 'GET'],
      ['/v1/gl/rule-sets', 'POST'],
      [`/v1/gl/rule-sets/${ID}/rules`, 'PUT'],
      [`/v1/gl/rule-sets/${ID}/submit`, 'POST'],
      ['/v1/gl/posting-preview', 'POST'],
      ['/v1/gl/posting-events?eventType=invoice_issued&q=INV', 'GET'],
    ]);
    for (const [, , init] of mocks.apiFetch.mock.calls.slice(2, 6)) {
      expect(new Headers(init?.headers).get('idempotency-key')).toBe(KEY);
    }
  });
});
