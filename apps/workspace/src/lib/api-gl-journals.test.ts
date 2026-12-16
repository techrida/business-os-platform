import { beforeEach, expect, it, vi } from 'vitest';

import {
  exportAccountLedger,
  getTrialBalance,
  listJournals,
  repostJournal,
} from './api-gl-journals';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));
const session = { roles: ['accountant'] } as Session;
beforeEach(() => vi.clearAllMocks());

it('lists journals without export query flags', async () => {
  const response = Response.json([]);
  response.headers.set('x-total-count', '0');
  api.apiFetch.mockResolvedValue(response);
  await listJournals(session, { journalType: 'system', limit: 25, offset: 0 });
  expect(api.apiFetch).toHaveBeenCalledWith(
    session,
    '/v1/gl/journals?journalType=system&limit=25&offset=0',
  );
});

it('reads trial balance through a READ_ONLY GET query', async () => {
  api.apiFetch.mockResolvedValue(Response.json({}));
  await expect(getTrialBalance(session, { periodId: 'period' })).rejects.toBeDefined();
  expect(api.apiFetch).toHaveBeenCalledWith(
    session,
    '/v1/gl/reports/trial-balance?periodId=period',
    undefined,
  );
});

it('posts audited ledger export and repost commands', async () => {
  api.apiFetch.mockResolvedValue(Response.json({}));
  await expect(
    exportAccountLedger(session, 'a/b', { from: '2026-01-01', to: '2026-12-31' }),
  ).rejects.toBeDefined();
  expect(api.apiFetch).toHaveBeenLastCalledWith(session, '/v1/gl/accounts/a%2Fb/ledger/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"from":"2026-01-01","to":"2026-12-31"}',
  });
  api.apiFetch.mockResolvedValue(Response.json({}));
  await expect(
    repostJournal(session, 'journal-id', { expectedVersion: 1, reason: 'Fix account' }, 'key'),
  ).rejects.toBeDefined();
  expect(api.apiFetch).toHaveBeenLastCalledWith(session, '/v1/gl/journals/journal-id/repost', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'key' },
    body: '{"expectedVersion":1,"reason":"Fix account"}',
  });
});
