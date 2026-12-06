import type { RetentionRunDto, RetentionStatusDto } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from './api';
import { getRetentionStatus, listRetentionRuns } from './api-people-retention';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const session = {} as Session;
const run: RetentionRunDto = {
  id: '11111111-1111-4111-8111-111111111111',
  runDate: '2026-12-05',
  dataClass: 'checkin_photo',
  retentionMonths: 6,
  cutOff: '2026-06-05',
  outcome: 'purged',
  purgedCount: 3,
  detail: { 'fake.photo': 3 },
  createdAt: '2026-12-05T00:15:00+05:45',
};
const status: RetentionStatusDto = {
  classes: [
    { dataClass: 'checkin_photo', months: 6, version: 1, lastRun: run },
    { dataClass: 'raw_punches', months: null, version: null, lastRun: null },
  ],
};

beforeEach(() => vi.resetAllMocks());

describe('Retention client', () => {
  it('getRetentionStatus and listRetentionRuns call the routes and parse the answers', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(status));
    expect(await getRetentionStatus(session)).toEqual(status);
    expect(apiFetch).toHaveBeenLastCalledWith(session, '/v1/people/retention/status', undefined);

    vi.mocked(apiFetch).mockResolvedValueOnce(
      Response.json([run], { headers: { 'x-total-count': '7' } }),
    );
    expect(await listRetentionRuns(session, { limit: 1, offset: 2 })).toEqual({
      items: [run],
      total: 7,
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/people/retention/runs?limit=1&offset=2',
      undefined,
    );

    vi.mocked(apiFetch).mockResolvedValueOnce(
      Response.json([], { headers: { 'x-total-count': '0' } }),
    );
    expect(await listRetentionRuns(session)).toEqual({ items: [], total: 0 });
    expect(apiFetch).toHaveBeenLastCalledWith(session, '/v1/people/retention/runs', undefined);

    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ classes: [{ dataClass: 'x' }] }));
    await expect(getRetentionStatus(session)).rejects.toMatchObject({ status: 502 });
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json([run]));
    await expect(listRetentionRuns(session)).rejects.toMatchObject({ status: 502 });
  });
});
