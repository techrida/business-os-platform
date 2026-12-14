import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  commitAttendanceImport,
  createAttendanceDeviceUser,
  listAttendanceImports,
  previewAttendanceImport,
} from './api-attendance-imports';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const session: Session = {
  id: 'A'.repeat(43),
  sub: '00000000-0000-4000-8000-0000000000a1',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['hr'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
  const requestInit = init ?? {};
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  const headers = new Headers(requestInit.headers);
  const raw = requestInit.body;
  return {
    url: new URL(href),
    method: requestInit.method ?? 'GET',
    contentType: headers.get('content-type'),
    idempotencyKey: headers.get('idempotency-key'),
    body: typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw,
  };
}

const BATCH_ID = '00000000-0000-4000-8000-0000000000b1';
const DEVICE_ID = '00000000-0000-4000-8000-0000000000d1';
const EMPLOYEE_ID = '00000000-0000-4000-8000-0000000000e1';
const USER_ID = '00000000-0000-4000-8000-0000000000a1';

const batch = {
  id: BATCH_ID,
  deviceId: DEVICE_ID,
  source: 'file',
  fileName: 'x.csv',
  fileSha256: 'a'.repeat(64),
  format: 'csv_basic',
  status: 'previewed',
  rowsTotal: 1,
  rowsNew: 1,
  rowsDuplicate: 0,
  rowsInvalid: 0,
  rowsDigest: null,
  punchMin: '2026-12-04T03:15:00.000Z',
  punchMax: '2026-12-04T03:15:00.000Z',
  importedBy: USER_ID,
  committedAt: null,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  deviceName: 'Front door',
  importedByName: 'Holly Day',
};

const detail = {
  ...batch,
  previewRows: [
    {
      lineNo: 1,
      deviceUserId: '101',
      punchedAt: '2026-12-04T03:15:00.000Z',
      punchType: null,
      verifyMode: null,
      payloadHash: 'b'.repeat(64),
      state: 'new',
    },
  ],
  previewErrors: [],
  openErrors: 0,
};

const deviceUser = {
  id: '00000000-0000-4000-8000-0000000000f1',
  deviceId: DEVICE_ID,
  deviceUserId: '101',
  employeeId: EMPLOYEE_ID,
  effectiveFrom: '2026-12-01',
  effectiveTo: null,
  createdBy: USER_ID,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  employee: {
    id: EMPLOYEE_ID,
    employeeNo: 'E-1',
    displayName: 'Anita Break',
    userId: USER_ID,
  },
  deviceName: 'Front door',
};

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

describe('attendance import routes client', () => {
  it('F1 calls the routes with the right method, path, headers and body', async () => {
    const bytes = new Uint8Array([0x31, 0x2c, 0x32]).buffer;
    fetchMock.mockResolvedValueOnce(json(detail, 201));
    await previewAttendanceImport(
      session,
      { deviceId: 'd1', format: 'csv_basic', filename: 'x.csv' },
      bytes,
    );
    let call = lastCall();
    expect(call.method).toBe('POST');
    expect(call.url.pathname).toBe('/v1/attendance/imports/preview');
    expect(call.url.searchParams.get('deviceId')).toBe('d1');
    expect(call.url.searchParams.get('format')).toBe('csv_basic');
    expect(call.url.searchParams.get('filename')).toBe('x.csv');
    expect(call.contentType).toBe('application/octet-stream');
    expect(Array.from(new Uint8Array(call.body as ArrayBuffer))).toEqual([0x31, 0x2c, 0x32]);

    fetchMock.mockResolvedValueOnce(json(batch));
    await commitAttendanceImport(session, 'b1', 2);
    call = lastCall();
    expect(call.method).toBe('POST');
    expect(call.url.pathname).toBe('/v1/attendance/imports/b1/commit');
    expect(call.idempotencyKey).toBe('attendance-import-commit:b1:2');
    expect(call.body).toEqual({ expectedVersion: 2 });

    fetchMock.mockResolvedValueOnce(json([batch]));
    await listAttendanceImports(session, { status: ['previewed', 'committed'] });
    call = lastCall();
    expect(call.method).toBe('GET');
    expect(call.url.pathname).toBe('/v1/attendance/imports');
    expect(call.url.searchParams.getAll('status')).toEqual(['previewed', 'committed']);

    fetchMock.mockResolvedValueOnce(json(deviceUser, 201));
    const mapping = { deviceUserId: '101', employeeId: EMPLOYEE_ID, effectiveFrom: '2026-12-01' };
    await createAttendanceDeviceUser(session, mapping);
    call = lastCall();
    expect(call.method).toBe('POST');
    expect(call.url.pathname).toBe('/v1/attendance/device-users');
    expect(call.contentType).toBe('application/json');
    expect(call.body).toEqual(mapping);
  });
});
