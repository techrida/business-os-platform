import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  createPerformanceTemplate,
  movePerformanceCycle,
  publishPerformanceTemplateVersion,
  putCycleParticipants,
} from './api-performance';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const USER = '00000000-0000-4000-8000-0000000000a1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000b1';
const VERSION = '00000000-0000-4000-8000-0000000000b2';
const CYCLE = '00000000-0000-4000-8000-0000000000c1';
const NOW = '2026-12-06T00:00:00.000Z';

const session: Session = {
  id: 'A'.repeat(43),
  sub: USER,
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['hr'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const SPEC = {
  ratingScale: { min: 1, max: 5, labels: [{ value: 3, label: 'Meets expectations' }] },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'] as ('self' | 'manager')[],
      questions: [
        {
          id: 'q1',
          label: 'Overall rating',
          kind: 'rating' as const,
          required: true,
          weight: null,
        },
      ],
    },
  ],
  goalsEnabled: true,
};

const template = {
  id: TEMPLATE,
  name: 'Annual review',
  status: 'active',
  createdBy: USER,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  versions: [
    {
      id: VERSION,
      templateId: TEMPLATE,
      versionNo: 1,
      spec: SPEC,
      status: 'draft',
      publishedBy: null,
      publishedAt: null,
      createdBy: USER,
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ],
};

const progress = {
  not_started: 0,
  self_submitted: 0,
  manager_submitted: 0,
  moderated: 0,
  released: 0,
  acknowledged: 0,
  finalised: 0,
};
const cycle = {
  id: CYCLE,
  name: 'Annual 2026',
  periodStart: '2026-01-01',
  periodEnd: '2026-12-31',
  templateVersionId: VERSION,
  status: 'draft',
  selfDue: null,
  managerDue: null,
  releaseOn: null,
  openedAt: null,
  closedAt: null,
  createdBy: USER,
  version: 3,
  createdAt: NOW,
  updatedAt: NOW,
  templateName: 'Annual review',
  participants: 0,
  progress,
};

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function call(index: number): { path: string; method: string; body: string | undefined } {
  const [url, init] = fetchMock.mock.calls[index] ?? [];
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  return {
    path: new URL(href).pathname,
    method: init?.method ?? 'GET',
    body: typeof init?.body === 'string' ? init.body : undefined,
  };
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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  __resetEnvForTests();
});

it('F1 calls the routes with the right method, path and body', async () => {
  fetchMock.mockResolvedValueOnce(json(template, 201));
  fetchMock.mockResolvedValueOnce(json(template));
  fetchMock.mockResolvedValueOnce(json({ ...cycle, participantList: [], reviews: [] }));
  fetchMock.mockResolvedValueOnce(json({ ...cycle, status: 'manager_review' }));

  const created = await createPerformanceTemplate(session, { name: 'Annual review', spec: SPEC });
  await publishPerformanceTemplateVersion(session, 't1', 'v1', 2);
  await putCycleParticipants(session, 'c1', { expectedVersion: 3, employeeIds: ['e1'] });
  const moved = await movePerformanceCycle(session, 'c1', 'advance', 4);

  expect(created.id).toBe(TEMPLATE);
  expect(call(0)).toEqual({
    path: '/v1/performance/templates',
    method: 'POST',
    body: JSON.stringify({ name: 'Annual review', spec: SPEC }),
  });
  expect(call(1)).toEqual({
    path: '/v1/performance/templates/t1/versions/v1/publish',
    method: 'POST',
    body: '{"expectedVersion":2}',
  });
  expect(call(2)).toEqual({
    path: '/v1/performance/cycles/c1/participants',
    method: 'PUT',
    body: '{"expectedVersion":3,"employeeIds":["e1"]}',
  });
  expect(call(3)).toEqual({
    path: '/v1/performance/cycles/c1/advance',
    method: 'POST',
    body: '{"expectedVersion":4}',
  });
  expect(moved.status).toBe('manager_review');
});
