import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listExpenseHandoffs } from './api-expenses';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const session: Session = {
  id: 'A'.repeat(43),
  sub: '00000000-0000-4000-8000-0000000000a1',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['founder'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const handoff = {
  id: '00000000-0000-4000-8000-0000000000a1',
  kind: 'expense_reimbursement',
  sourceType: 'expense_claim',
  sourceId: '00000000-0000-4000-8000-0000000000a2',
  employeeId: '00000000-0000-4000-8000-0000000000a3',
  direction: 'pay_employee',
  amountNpr: '1500.00',
  status: 'open',
  financeRefId: null,
  financeReference: null,
  pickedAt: null,
  doneAt: null,
  cancelledAt: null,
  reopenCount: 0,
  reopenReason: null,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  employee: {
    id: '00000000-0000-4000-8000-0000000000a3',
    employeeNo: 'E-001',
    displayName: 'Anita Break',
    userId: '00000000-0000-4000-8000-0000000000a4',
  },
  sourceNumber: 'EC-0001',
};

const fetchMock = vi.fn<typeof fetch>();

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
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify([handoff]), {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-total-count': '1' },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  __resetEnvForTests();
});

describe('expense handoff client', () => {
  it('F1 preserves repeated filters and the total count', async () => {
    const result = await listExpenseHandoffs(session, {
      status: ['open', 'picked'],
      kind: ['expense_reimbursement'],
    });
    expect(result).toEqual({ items: [handoff], total: 1 });
    const [url] = fetchMock.mock.calls.at(-1) ?? [];
    const href = url instanceof Request ? url.url : url instanceof URL ? url.href : String(url);
    expect(new URL(href).pathname + new URL(href).search).toBe(
      '/v1/expenses/handoffs?status=open&status=picked&kind=expense_reimbursement',
    );
  });
});
