import { beforeEach, describe, expect, it, vi } from 'vitest';

import { exportBalanceSheet, exportProfitAndLoss } from './api-gl-reports';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));

const session = { roles: ['accountant'] } as Session;
const profitAndLossBody = {
  from: '2026-07-01',
  to: '2026-07-31',
  compareFrom: '2026-06-01',
  compareTo: '2026-06-30',
  projectId: '11111111-1111-4111-8111-111111111111',
};
const balanceSheetBody = { asOf: '2026-07-31', compareAsOf: '2026-06-30' };
const dto = {
  kind: 'profit_and_loss',
  layoutId: '22222222-2222-4222-8222-222222222222',
  isExample: true,
  reviewed: true,
  from: '2026-07-01',
  to: '2026-07-31',
  compareFrom: null,
  compareTo: null,
  drillFrom: '2026-07-01',
  booksState: 'trial',
  unpostedEvents: 0,
  unmappedCodes: [],
  lines: [],
};

beforeEach(() => vi.clearAllMocks());

describe('GL report exports', () => {
  it('posts the P&L export body to the dedicated API route', async () => {
    api.apiFetch.mockResolvedValue(Response.json(dto));

    expect(await exportProfitAndLoss(session, profitAndLossBody)).toEqual(dto);
    expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/gl/reports/profit-and-loss/export',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(profitAndLossBody),
      },
    );
  });

  it('posts the balance-sheet export body to the dedicated API route', async () => {
    api.apiFetch.mockResolvedValue(Response.json(dto));

    expect(await exportBalanceSheet(session, balanceSheetBody)).toEqual(dto);
    expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/gl/reports/balance-sheet/export',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(balanceSheetBody),
      },
    );
  });
});
