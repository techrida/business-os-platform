// The payables aging client (P7 unit F12): a read asks the GET with its filters, and an export POSTs to the export
// route, because that route writes the audit row.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getPayablesAging, getVendorStatement } from './api-payables-aging';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));
const session = { roles: ['finance'] } as Session;
beforeEach(() => vi.clearAllMocks());

const VENDOR_ID = '11111111-1111-4111-8111-111111111111';
const ZERO = {
  current: '0.00',
  d1_30: '0.00',
  d31_60: '0.00',
  d61_90: '0.00',
  d91_plus: '0.00',
};
const report = { asOf: '2026-12-05', rows: [], totalsNpr: ZERO };

describe('getPayablesAging', () => {
  it('asks the aging GET with its filters', async () => {
    api.apiFetch.mockResolvedValue(Response.json(report));
    await getPayablesAging(session, { asOf: '2026-12-05', currency: 'NPR' });
    expect(api.apiFetch).toHaveBeenCalledWith(
      session,
      '/v1/payables/aging?asOf=2026-12-05&currency=NPR',
      undefined,
    );
  });

  it('posts the export to the export route with the filters as the body', async () => {
    api.apiFetch.mockResolvedValue(Response.json(report));
    await getPayablesAging(session, { asOf: '2026-12-05', export: '1' });
    expect(api.apiFetch).toHaveBeenCalledWith(session, '/v1/payables/aging/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ asOf: '2026-12-05' }),
    });
  });
});

describe('getVendorStatement', () => {
  const period = { from: '2026-11-01', to: '2026-12-05' };
  const statements = [
    {
      vendor: { id: VENDOR_ID, name: 'A Co' },
      ...period,
      currency: 'NPR',
      opening: '0.00',
      closing: '0.00',
      advanceBalance: '0.00',
      lines: [],
    },
  ];

  it('asks the statement GET with the period', async () => {
    api.apiFetch.mockResolvedValue(Response.json(statements));
    await getVendorStatement(session, VENDOR_ID, period);
    expect(api.apiFetch).toHaveBeenCalledWith(
      session,
      `/v1/payables/vendors/${VENDOR_ID}/statement?from=2026-11-01&to=2026-12-05`,
      undefined,
    );
  });

  it('posts the statement export to its export route', async () => {
    api.apiFetch.mockResolvedValue(Response.json(statements));
    await getVendorStatement(session, VENDOR_ID, { ...period, export: '1' });
    expect(api.apiFetch).toHaveBeenCalledWith(
      session,
      `/v1/payables/vendors/${VENDOR_ID}/statement/export`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(period),
      },
    );
  });
});
