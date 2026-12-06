import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { addEmployeeManager, listPositions } from './api-employees';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

// The structure client of api-employees.ts (P7 unit H03, tests F1 and F2), with fetch mocked as api-employees.test.ts does.

vi.mock('server-only', () => ({}));

const USER_A = '00000000-0000-4000-8000-0000000000a1';
const EMP_A = '00000000-0000-4000-8000-0000000000e1';
const EMP_M = '00000000-0000-4000-8000-0000000000e2';
const DEPT = '00000000-0000-4000-8000-0000000000d1';
const POS = '00000000-0000-4000-8000-0000000000f1';
const ROW = '00000000-0000-4000-8000-0000000000f2';
const ORG_ID = '00000000-0000-4000-8000-000000000002';

const session: Session = {
  id: 'A'.repeat(43),
  sub: USER_A,
  orgId: ORG_ID,
  orgKind: 'staff',
  roles: ['founder'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function call(index: number): { url: URL; method: string; headers: Headers; body: unknown } {
  const [url, init] = fetchMock.mock.calls[index] ?? [];
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  return {
    url: new URL(href),
    method: init?.method ?? 'GET',
    headers: new Headers(init?.headers),
    body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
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

it('F1 listPositions sends one status param per value and reads the total', async () => {
  const position = {
    id: POS,
    title: 'Site engineer',
    departmentId: DEPT,
    departmentName: 'Civil works',
    grade: null,
    status: 'active',
    holders: 2,
    version: 1,
    updatedAt: '2026-12-06T10:00:00.000Z',
  };
  fetchMock.mockResolvedValueOnce(json([position], 200, { 'x-total-count': '3' }));

  const page = await listPositions(session, { status: ['active', 'retired'], departmentId: DEPT });

  const sent = call(0).url;
  expect(sent.pathname).toBe('/v1/positions');
  expect(sent.searchParams.getAll('status')).toEqual(['active', 'retired']);
  expect(sent.searchParams.get('departmentId')).toBe(DEPT);
  expect(page.total).toBe(3);
  expect(page.items.map((p) => p.holders)).toEqual([2]);
});

it('F2 addEmployeeManager sends the idempotency key and parses the answer', async () => {
  const row = {
    id: ROW,
    employeeId: EMP_A,
    managerEmployeeId: EMP_M,
    kind: 'functional',
    projectId: null,
    effectiveFrom: '2026-12-06',
    effectiveTo: null,
    endReason: null,
    createdBy: USER_A,
    version: 1,
    createdAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:00.000Z',
    manager: { id: EMP_M, employeeNo: 'E-0002', displayName: 'Penny Pincher', userId: null },
    projectName: null,
  };
  fetchMock.mockResolvedValueOnce(json(row, 201));
  const body = {
    managerEmployeeId: EMP_M,
    kind: 'functional' as const,
    effectiveFrom: '2026-12-06',
  };

  const added = await addEmployeeManager(session, EMP_A, body, 'k-mgr');

  const sent = call(0);
  expect(sent.method).toBe('POST');
  expect(sent.url.pathname).toBe(`/v1/employees/${EMP_A}/managers`);
  expect(sent.headers.get('idempotency-key')).toBe('k-mgr');
  expect(sent.body).toEqual(body);
  expect(added.manager.displayName).toBe('Penny Pincher');
});
