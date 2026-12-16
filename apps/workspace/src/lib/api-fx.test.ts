import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetEnvForTests } from './env';
import type { Session } from './session';
import {
  correctFxRate,
  listFxRateCorrections,
  listFxRevaluations,
  submitFxRevaluation,
} from './api-fx';

vi.mock('server-only', () => ({}));

const RATE_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const KEY = 'f22-key-1';
const session: Session = {
  id: 'A'.repeat(43),
  sub: 'user-1',
  orgId: RATE_ID,
  orgKind: 'staff',
  roles: ['finance'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const correction = {
  id: RUN_ID,
  fxRateId: RATE_ID,
  newRateNpr: '135.5',
  reason: 'Wrong daily rate',
  status: 'pending_approval',
  approvalRequestId: null,
  requestedBy: RATE_ID,
  appliedAt: null,
  version: 1,
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  currency: 'USD',
  rateDate: '2026-12-09',
  oldRateNpr: '133',
  requestedByName: 'Finance User',
};

const revaluation = {
  id: RUN_ID,
  fiscalPeriodId: RATE_ID,
  asOfDate: '2026-08-16',
  rates: [],
  status: 'draft',
  approvalRequestId: null,
  preparedBy: RATE_ID,
  postedAt: null,
  reversedAt: null,
  totalGainNpr: '0.00',
  totalLossNpr: '0.00',
  version: 1,
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  periodName: '2083/04',
};

const fetchMock = vi.fn<typeof fetch>();

function answer(body: unknown, headers: Record<string, string> = {}): void {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json', ...headers },
    }),
  );
}

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
  const requestInit = init ?? {};
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  return { url: new URL(href), init: requestInit, headers: new Headers(requestInit.headers) };
}

beforeEach(() => {
  vi.stubEnv('API_INTERNAL_URL', 'http://api:3001');
  for (const [key, value] of Object.entries({
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'client-123',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'proj-42',
    WORKSPACE_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://valkey.test:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  }))
    vi.stubEnv(key, value);
  __resetEnvForTests();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  __resetEnvForTests();
});

describe('FX workspace API client', () => {
  it('W1 reads correction and revaluation pages with their query and total count', async () => {
    answer([correction], { 'x-total-count': '12' });
    expect(
      await listFxRateCorrections(session, { status: 'pending_approval', limit: 25, offset: 25 }),
    ).toEqual({
      items: [correction],
      total: 12,
    });
    expect(lastCall().url.pathname).toBe('/v1/fx/rate-corrections');
    expect(lastCall().url.searchParams.get('status')).toBe('pending_approval');
    expect(lastCall().url.searchParams.get('offset')).toBe('25');

    answer([revaluation], { 'x-total-count': '1' });
    expect(await listFxRevaluations(session, { limit: 25, offset: 0 })).toEqual({
      items: [revaluation],
      total: 1,
    });
    expect(lastCall().url.pathname).toBe('/v1/fx/revaluations');
  });

  it('sends writes to the scoped routes with the idempotency key and version', async () => {
    answer(correction);
    await correctFxRate(session, RATE_ID, { newRateNpr: '135.5', reason: 'Wrong daily rate' }, KEY);
    let request = lastCall();
    expect(request.url.pathname).toBe(`/v1/admin/fx-rates/${RATE_ID}/correct`);
    expect(request.init.method).toBe('POST');
    expect(request.headers.get('idempotency-key')).toBe(KEY);
    expect(JSON.parse(request.init.body as string)).toEqual({
      newRateNpr: '135.5',
      reason: 'Wrong daily rate',
    });

    answer({ ...revaluation, lines: [] });
    await submitFxRevaluation(session, RUN_ID, 4, KEY);
    request = lastCall();
    expect(request.url.pathname).toBe(`/v1/fx/revaluations/${RUN_ID}/submit`);
    expect(JSON.parse(request.init.body as string)).toEqual({ expectedVersion: 4 });
    expect(request.headers.get('idempotency-key')).toBe(KEY);
  });
});
