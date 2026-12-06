import type { WorkSummaryDto } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from './api';
import { getWorkSummary } from './api-people-me';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const session = {} as Session;
const summary: WorkSummaryDto = {
  employeeId: '11111111-1111-4111-8111-111111111111',
  tiles: [
    {
      key: 'tasks',
      title: 'My tasks',
      headline: '2 open',
      lines: ['1 overdue'],
      links: [{ label: 'Open projects', href: '/projects' }],
    },
  ],
  team: { awayToday: [], approvalsWaiting: 3 },
};

beforeEach(() => vi.resetAllMocks());

describe('Work summary client', () => {
  it('getWorkSummary calls the route and parses it', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(summary));
    expect(await getWorkSummary(session)).toEqual(summary);
    expect(apiFetch).toHaveBeenCalledWith(session, '/v1/me/work-summary', undefined);

    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ ...summary, team: 'none' }));
    await expect(getWorkSummary(session)).rejects.toMatchObject({ status: 502 });

    vi.mocked(apiFetch).mockResolvedValueOnce(
      Response.json({ error: { code: 'forbidden', message: 'No' } }, { status: 403 }),
    );
    await expect(getWorkSummary(session)).rejects.toMatchObject({ status: 403 });
  });
});
