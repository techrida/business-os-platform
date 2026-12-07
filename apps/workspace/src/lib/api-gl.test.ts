import { beforeEach, expect, it, vi } from 'vitest';

import { exportGlAccounts, listGlAccounts } from './api-gl';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));
const session = { roles: ['accountant'] } as Session;
beforeEach(() => vi.clearAllMocks());

it('reads the chart with GET and no export flag', async () => {
  api.apiFetch.mockResolvedValue(Response.json([]));
  expect(await listGlAccounts(session, { status: 'active' })).toEqual([]);
  expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(
    session,
    '/v1/gl/accounts?status=active',
    undefined,
  );
});

it('posts the chart export with the same filters in the body', async () => {
  api.apiFetch.mockResolvedValue(Response.json([]));
  expect(await exportGlAccounts(session)).toEqual([]);
  expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(session, '/v1/gl/accounts/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
});
