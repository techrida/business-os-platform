import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cancelTravelAdvance,
  createTravelAdvance,
  getAdvanceOutstanding,
  getTravelAdvance,
  linkClaimAdvance,
  listExpenseClaims,
  listTravelAdvances,
  previewExpenseClaim,
  putExpenseClaimLines,
  requestAdvanceRefund,
  sendAdvanceToRecovery,
  submitExpenseClaim,
  submitTravelAdvance,
  updateTravelAdvance,
  writeOffAdvance,
} from './api-expenses';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const TOKEN = 'eyJ.secret-access-token.sig';
const USER = '00000000-0000-4000-8000-0000000000a1';
const EMPLOYEE = '00000000-0000-4000-8000-0000000000e1';
const CLAIM = '00000000-0000-4000-8000-0000000000c1';
const COST_CENTER = '00000000-0000-4000-8000-0000000000cc';
const CATEGORY = '00000000-0000-4000-8000-0000000000ca';
const ORG_ID = '00000000-0000-4000-8000-000000000002';
const AT = '2026-12-07T06:00:00.000Z';

const session: Session = {
  id: 'A'.repeat(43),
  sub: USER,
  orgId: ORG_ID,
  orgKind: 'staff',
  roles: ['employee'],
  accessToken: TOKEN,
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const employee = { id: EMPLOYEE, employeeNo: 'D-001', displayName: 'Anita Break', userId: USER };
const listItem = {
  id: CLAIM,
  number: 'EXP-0001',
  employee,
  purpose: 'Client visit',
  totalNpr: '1000.00',
  payableNpr: '1000.00',
  status: 'draft',
  overPolicy: false,
  submittedAt: null,
  version: 3,
};
const claim = {
  id: CLAIM,
  number: 'EXP-0001',
  employeeId: EMPLOYEE,
  purpose: 'Client visit',
  costCenterId: COST_CENTER,
  projectId: null,
  advanceId: null,
  totalNpr: '1000.00',
  reimbursableNpr: '1000.00',
  advanceAppliedNpr: '0.00',
  payableNpr: '1000.00',
  overPolicy: false,
  status: 'draft',
  approvalRequestId: null,
  filedBy: USER,
  submittedAt: null,
  approvedAt: null,
  paidAt: null,
  version: 3,
  createdAt: AT,
  updatedAt: AT,
  employee,
  lines: [],
  advanceNumber: null,
  handoffStatus: null,
};
const advance = {
  id: '00000000-0000-4000-8000-0000000000d1',
  number: 'ADV-0001',
  employeeId: EMPLOYEE,
  purpose: 'Client visit',
  destination: 'Pokhara',
  tripStart: '2026-12-14',
  tripEnd: '2026-12-16',
  currency: 'NPR' as const,
  amount: '5000.00',
  fxRate: '1.000000',
  fxRateDate: '2026-12-07',
  fxRateSource: 'NPR',
  amountNpr: '5000.00',
  costCenterId: COST_CENTER,
  projectId: null,
  settlementDueDate: '2027-01-15',
  overPolicy: false,
  status: 'draft' as const,
  approvalRequestId: null,
  filedBy: USER,
  submittedAt: null,
  approvedAt: null,
  disbursedAt: null,
  settledAt: null,
  version: 3,
  createdAt: AT,
  updatedAt: AT,
  employee,
  outstandingNpr: '0.00',
  overdue: false,
  entries: [],
  claims: [],
  openHandoffKinds: [],
  writeOffEnabled: false,
};
const line = {
  expenseDate: '2026-12-07',
  categoryId: CATEGORY,
  paymentMethod: 'cash' as const,
  currency: 'NPR' as const,
  amount: '1000',
  taxAmount: '0',
  receiptDocumentIds: [],
};

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function lastCall(): { url: URL; method: string; headers: Headers; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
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

describe('expenses client', () => {
  it('calls the expense routes with the right method, path, key and body', async () => {
    fetchMock.mockResolvedValueOnce(json([listItem], 200, { 'x-total-count': '1' }));
    const page = await listExpenseClaims(session, { view: 'mine', status: ['draft', 'submitted'] });
    expect(page).toEqual({ items: [listItem], total: 1 });
    let sent = lastCall();
    expect(sent.method).toBe('GET');
    expect(`${sent.url.pathname}${sent.url.search}`).toBe(
      '/v1/expenses/claims?view=mine&status=draft&status=submitted',
    );

    fetchMock.mockResolvedValueOnce(json(claim));
    await putExpenseClaimLines(session, 'c1', { expectedVersion: 2, lines: [line] });
    sent = lastCall();
    expect(sent.method).toBe('PUT');
    expect(sent.url.pathname).toBe('/v1/expenses/claims/c1/lines');
    expect(sent.body).toEqual({ expectedVersion: 2, lines: [line] });

    fetchMock.mockResolvedValueOnce(json({ ...claim, status: 'submitted' }));
    await submitExpenseClaim(session, 'c1', { expectedVersion: 3 }, 'key-1');
    sent = lastCall();
    expect(sent.method).toBe('POST');
    expect(sent.url.pathname).toBe('/v1/expenses/claims/c1/submit');
    expect(sent.headers.get('idempotency-key')).toBe('key-1');
    expect(sent.body).toEqual({ expectedVersion: 3 });

    fetchMock.mockResolvedValueOnce(
      json({
        totalNpr: '0.00',
        reimbursableNpr: '0.00',
        overPolicy: false,
        lines: [],
        blockers: [],
      }),
    );
    await previewExpenseClaim(session, 'c1');
    sent = lastCall();
    expect(sent.method).toBe('POST');
    expect(sent.url.pathname).toBe('/v1/expenses/claims/c1/preview');
  });

  it('calls the travel advance endpoints with parsed results and idempotency keys', async () => {
    const input = {
      purpose: 'Client visit',
      destination: 'Pokhara',
      tripStart: '2026-12-14',
      tripEnd: '2026-12-16',
      currency: 'NPR' as const,
      amount: '5000.00',
      costCenterId: COST_CENTER,
    };
    fetchMock.mockResolvedValueOnce(json(advance));
    await createTravelAdvance(session, input);
    const created = lastCall();
    expect(created.method).toBe('POST');
    expect(created.url.pathname).toBe('/v1/expenses/advances');
    expect(created.body).toEqual(input);

    fetchMock.mockResolvedValueOnce(json(advance));
    await updateTravelAdvance(session, 'a1', { expectedVersion: 3, advance: input });
    const updated = lastCall();
    expect(updated.method).toBe('PATCH');
    expect(updated.url.pathname).toBe('/v1/expenses/advances/a1');

    fetchMock.mockResolvedValueOnce(json(advance));
    await submitTravelAdvance(session, 'a1', { expectedVersion: 3 }, 'submit-key');
    const submitted = lastCall();
    expect(submitted.method).toBe('POST');
    expect(submitted.url.pathname).toBe('/v1/expenses/advances/a1/submit');
    expect(submitted.headers.get('idempotency-key')).toBe('submit-key');

    fetchMock.mockResolvedValueOnce(json(advance));
    await cancelTravelAdvance(session, 'a1', { expectedVersion: 3 });
    expect(lastCall().url.pathname).toBe('/v1/expenses/advances/a1/cancel');
    fetchMock.mockResolvedValueOnce(json(advance));
    await requestAdvanceRefund(session, 'a1', { expectedVersion: 3 });
    expect(lastCall().url.pathname).toBe('/v1/expenses/advances/a1/refund-request');
    fetchMock.mockResolvedValueOnce(json(advance));
    await sendAdvanceToRecovery(session, 'a1', { expectedVersion: 3, reason: 'Overdue' });
    expect(lastCall().url.pathname).toBe('/v1/expenses/advances/a1/send-to-recovery');
    fetchMock.mockResolvedValueOnce(json(advance));
    await writeOffAdvance(
      session,
      'a1',
      { expectedVersion: 3, amountNpr: '100.00', reason: 'Lost receipt' },
      'write-off-key',
    );
    expect(lastCall().url.pathname).toBe('/v1/expenses/advances/a1/write-off');
    expect(lastCall().headers.get('idempotency-key')).toBe('write-off-key');

    fetchMock.mockResolvedValueOnce(json(claim));
    await linkClaimAdvance(session, CLAIM, { expectedVersion: 3, advanceId: advance.id });
    expect(lastCall().url.pathname).toBe(`/v1/expenses/claims/${CLAIM}/link-advance`);

    fetchMock.mockResolvedValueOnce(json([advance], 200, { 'x-total-count': '1' }));
    expect(
      await listTravelAdvances(session, {
        view: 'all',
        status: ['draft', 'disbursed'],
        overdue: 'true',
        limit: 10,
      }),
    ).toEqual({ items: [advance], total: 1 });
    expect(`${lastCall().url.pathname}${lastCall().url.search}`).toBe(
      '/v1/expenses/advances?view=all&status=draft&status=disbursed&overdue=true&limit=10',
    );

    const outstanding = { asOf: '2026-12-07', totalNpr: '0.00', buckets: [], rows: [] };
    fetchMock.mockResolvedValueOnce(json(outstanding));
    expect(await getAdvanceOutstanding(session)).toEqual(outstanding);
    expect(lastCall().url.pathname).toBe('/v1/expenses/advances/outstanding');
    fetchMock.mockResolvedValueOnce(json(advance));
    expect(await getTravelAdvance(session, 'a1')).toEqual(advance);
    expect(lastCall().url.pathname).toBe('/v1/expenses/advances/a1');
  });
});
