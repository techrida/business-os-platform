import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  createEmployee,
  getMyEmployee,
  listEmployees,
  revealEmployeeIdentifier,
} from './api-employees';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const USER_A = '00000000-0000-4000-8000-0000000000a1';
const EMP_A = '00000000-0000-4000-8000-0000000000e1';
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

const employee = {
  id: EMP_A,
  displayName: 'Anita Break',
  legalName: 'Anita Break',
  preferredName: null,
  positionTitle: null,
  departmentId: null,
  departmentName: null,
  manager: null,
};

const listItem = {
  id: EMP_A,
  displayName: 'Anita Break',
  positionTitle: null,
  departmentId: null,
  departmentName: null,
  manager: null,
};

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function call(index: number): { url: URL; method: string; headers: Headers } {
  const [url, init] = fetchMock.mock.calls[index] ?? [];
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  return {
    url: new URL(href),
    method: init?.method ?? 'GET',
    headers: new Headers(init?.headers),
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

it('reads my record and lists employees with each status as its own param', async () => {
  fetchMock.mockResolvedValueOnce(
    json({ employee: null, bankAccounts: [], lineManager: null, directReportCount: 0 }),
  );
  fetchMock.mockResolvedValueOnce(json([listItem], 200, { 'x-total-count': '7' }));

  const mine = await getMyEmployee(session);
  const page = await listEmployees(session, { status: ['active', 'suspended'], q: 'an' });

  expect(mine.employee).toBeNull();
  expect(call(0).url.pathname).toBe('/v1/me/employee');
  const list = call(1).url;
  expect(list.pathname).toBe('/v1/employees');
  expect(list.searchParams.getAll('status')).toEqual(['active', 'suspended']);
  expect(list.searchParams.get('q')).toBe('an');
  expect(page.total).toBe(7);
  expect(page.items.map((i) => i.id)).toEqual([EMP_A]);
});

it('writes send the key or the ID token header', async () => {
  fetchMock.mockResolvedValueOnce(json(employee, 201));
  fetchMock.mockResolvedValueOnce(json({ value: '123456789' }));

  await createEmployee(
    session,
    { employeeNo: 'E-0001', legalName: 'Anita Break', employmentType: 'permanent' },
    'k1',
  );
  const revealed = await revealEmployeeIdentifier(session, EMP_A, 'pan', 'tok');

  const create = call(0);
  expect(create.method).toBe('POST');
  expect(create.url.pathname).toBe('/v1/employees');
  expect(create.headers.get('idempotency-key')).toBe('k1');
  const reveal = call(1);
  expect(reveal.method).toBe('POST');
  expect(reveal.url.pathname).toBe(`/v1/employees/${EMP_A}/identifiers/pan/reveal`);
  expect(reveal.headers.get('x-bos-id-token')).toBe('tok');
  expect(revealed.value).toBe('123456789');
});
