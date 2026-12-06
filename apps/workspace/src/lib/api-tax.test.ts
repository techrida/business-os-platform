import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTdsRegister } from './api-tax';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));
const session = { roles: ['accountant'] } as Session;
beforeEach(() => vi.clearAllMocks());

const period = { from: '2026-11-01', to: '2026-11-30' };
const dto = { ...period, rows: [], totalBaseNpr: '0.00', totalTdsNpr: '0.00', reviewed: true };

describe('getTdsRegister (F20)', () => {
  it('asks for one register with the period', async () => {
    api.apiFetch.mockResolvedValue(Response.json(dto));
    expect(
      await getTdsRegister(session, 'withheld', { from: '2026-11-01', to: '2026-11-30' }),
    ).toEqual(dto);
    expect(api.apiFetch).toHaveBeenCalledWith(
      session,
      '/v1/tax/tds/withheld?from=2026-11-01&to=2026-11-30',
      undefined,
    );
  });

  it('posts an export to the export route with the period as the body', async () => {
    api.apiFetch.mockResolvedValue(Response.json(dto));
    await getTdsRegister(session, 'deducted', { ...period, export: '1' });
    expect(api.apiFetch).toHaveBeenCalledWith(session, '/v1/tax/tds/deducted/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(period),
    });
  });
});
