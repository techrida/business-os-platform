import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createHoliday,
  deleteHoliday,
  getCalendarDays,
  getHolidayYear,
  publishHolidayYear,
} from './api-work-calendar';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const session: Session = {
  id: 'A'.repeat(43),
  sub: '00000000-0000-4000-8000-000000000001',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['founder'],
  accessToken: 'token-1',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};
const HOLIDAY_ID = '00000000-0000-4000-8000-0000000000aa';

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function call(index: number): { url: URL; method: string; headers: Headers; body: unknown } {
  const [url, init] = fetchMock.mock.calls[index] ?? [];
  const requestInit = init ?? {};
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  return {
    url: new URL(href),
    method: requestInit.method ?? 'GET',
    headers: new Headers(requestInit.headers),
    body:
      typeof requestInit.body === 'string' ? (JSON.parse(requestInit.body) as unknown) : undefined,
  };
}

const holiday = {
  id: HOLIDAY_ID,
  calendarId: '00000000-0000-4000-8000-0000000000bb',
  holidayDate: '2026-12-08',
  name: 'Test Holiday',
  nameNp: null,
  kind: 'public',
  audience: 'all',
  halfDay: false,
  bsYear: 2083,
  createdBy: '00000000-0000-4000-8000-000000000001',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  bs: '2083-08-22',
};
const year = { bsYear: 2083, status: 'draft', revision: 0, publishedAt: null, holidays: [holiday] };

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

describe('work calendar client', () => {
  it('reads days and a holiday year with the right query', async () => {
    fetchMock.mockResolvedValueOnce(json([])).mockResolvedValueOnce(json(year));
    await getCalendarDays(session, { from: '2026-12-06', to: '2026-12-12' });
    await getHolidayYear(session, 2083);
    expect(`${call(0).url.pathname}${call(0).url.search}`).toBe(
      '/v1/work-calendar/days?from=2026-12-06&to=2026-12-12',
    );
    expect(`${call(1).url.pathname}${call(1).url.search}`).toBe(
      '/v1/work-calendar/holidays?bsYear=2083',
    );
  });

  it('writes send the key, the method and the version', async () => {
    fetchMock
      .mockResolvedValueOnce(json(holiday, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        json({
          ...year,
          status: 'published',
          revision: 1,
          publishedAt: '2026-12-02T00:00:00.000Z',
        }),
      );
    const {
      id: _id,
      calendarId: _c,
      bsYear: _y,
      createdBy: _b,
      version: _v,
      createdAt: _ca,
      updatedAt: _u,
      bs: _bs,
      nameNp: _n,
      ...body
    } = holiday;
    await createHoliday(session, { ...body, kind: 'public', audience: 'all' }, 'k1');
    await deleteHoliday(session, 'h1', 3);
    await publishHolidayYear(session, 2083);
    expect(call(0).method).toBe('POST');
    expect(call(0).headers.get('idempotency-key')).toBe('k1');
    expect(call(1).method).toBe('DELETE');
    expect(`${call(1).url.pathname}${call(1).url.search}`).toBe(
      '/v1/work-calendar/holidays/h1?expectedVersion=3',
    );
    expect(call(2).method).toBe('POST');
    expect(call(2).url.pathname).toBe('/v1/work-calendar/years/publish');
    expect(call(2).body).toEqual({ bsYear: 2083 });
  });
});
