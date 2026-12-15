import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createStockIssue,
  listIssueProjects,
  listStockIssues,
  postStockIssue,
  reverseStockIssue,
} from './api-stock-issues';
import { apiFetch } from './api';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const session = { roles: ['warehouse'] } as Session;
const id = '11111111-1111-4111-8111-111111111111';
const view = {
  id,
  number: null,
  purpose: 'internal_use',
  projectId: null,
  projectName: null,
  departmentName: 'Ops',
  warehouseCode: 'MAIN',
  status: 'draft',
  occurredOn: null,
  isReversal: false,
  costCenterId: null,
  departmentId: id,
  warehouseId: id,
  reversesIssueId: null,
  reversesIssueNumber: null,
  reason: null,
  postedAt: null,
  version: 1,
  lines: [],
  can: { edit: true, post: true, discard: true, reverse: false },
};
const item = {
  id,
  number: null,
  purpose: 'internal_use',
  projectId: null,
  projectName: null,
  departmentName: 'Ops',
  warehouseCode: 'MAIN',
  status: 'draft',
  occurredOn: null,
  isReversal: false,
  lineCount: 0,
};

beforeEach(() => vi.clearAllMocks());

describe('stock issue client', () => {
  it('builds list and project queries with validated responses', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(
      new Response(JSON.stringify([item]), { headers: { 'x-total-count': '1' } }),
    );
    expect(
      await listStockIssues(session, {
        q: 'cab',
        status: ['draft'],
        purpose: ['internal_use'],
        limit: 25,
        offset: 0,
      }),
    ).toEqual({ items: [item], total: 1 });
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/inventory/issues?q=cab&status=draft&purpose=internal_use&limit=25&offset=0',
    );

    vi.mocked(apiFetch).mockResolvedValueOnce(
      new Response(JSON.stringify([{ id, code: 'PR-1', name: 'Project', status: 'active' }])),
    );
    expect(await listIssueProjects(session, { q: 'project' })).toEqual([
      { id, code: 'PR-1', name: 'Project', status: 'active' },
    ]);
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/inventory/issues/projects?q=project',
      undefined,
    );
  });

  it('sends an idempotent create and post command', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(JSON.stringify(view)));
    await createStockIssue(
      session,
      {
        purpose: 'internal_use',
        departmentId: id,
        warehouseId: id,
        lines: [{ itemId: id, locationId: id, quantity: '1' }],
      },
      'key-create',
    );
    const createRequest = vi.mocked(apiFetch).mock.calls.at(-1)?.[2];
    expect(createRequest?.method).toBe('POST');
    expect(new Headers(createRequest?.headers).get('idempotency-key')).toBe('key-create');

    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(JSON.stringify(view)));
    await postStockIssue(session, id, { occurredOn: '2026-12-15', expectedVersion: 1 }, 'key-post');
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/inventory/issues/' + id + '/post',
      expect.objectContaining({ method: 'POST' }),
    );

    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(JSON.stringify(view)));
    await reverseStockIssue(
      session,
      id,
      {
        reason: 'Wrong project',
        occurredOn: '2026-12-15',
        lines: [{ issueLineId: id, quantity: '1' }],
      },
      'key-reverse',
    );
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/inventory/issues/' + id + '/reverse',
      expect.objectContaining({ method: 'POST' }),
    );
    const reverseRequest = vi.mocked(apiFetch).mock.calls.at(-1)?.[2];
    expect(new Headers(reverseRequest?.headers).get('idempotency-key')).toBe('key-reverse');
  });
});
