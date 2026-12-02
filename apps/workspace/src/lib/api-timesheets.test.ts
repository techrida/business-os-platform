import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from './api';
import * as timesheets from './api-timesheets';
import type { Session } from './session';
import type { TimesheetEntryDto, TimesheetEntryInput } from '@bos/contracts';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));
const id = '11111111-1111-4111-8111-111111111111';
const session = {} as Session;
const input: TimesheetEntryInput = {
  projectId: id,
  workItemId: null,
  workDate: '2026-12-01',
  unit: 'half_day',
  quantity: '1',
  billable: true,
  description: 'Design',
};
const entry: TimesheetEntryDto = {
  ...input,
  workItemId: null,
  id,
  userId: id,
  hours: '3.75',
  status: 'draft',
  approvalRequestId: null,
  version: 1,
  updatedAt: '2026-12-01T00:00:00Z',
};
beforeEach(() => vi.resetAllMocks());
describe('Timesheets client', () => {
  it('serializes the list filters and parses the match count, not the array length', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(
      Response.json([entry], { headers: { 'x-total-count': '42' } }),
    );
    expect(
      await timesheets.listTimesheetEntries(session, {
        from: '2026-12-01',
        to: '2026-12-05',
        status: ['draft', 'returned'],
        limit: 50,
      }),
    ).toEqual({ items: [entry], total: 42 });
    expect(apiFetch).toHaveBeenCalledWith(
      session,
      '/v1/timesheets/entries?from=2026-12-01&to=2026-12-05&status=draft&status=returned&limit=50',
      undefined,
    );
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json([]));
    await expect(timesheets.listTimesheetEntries(session)).rejects.toMatchObject({ status: 502 });
  });
  it('uses the create, update, submit and delete paths and idempotency headers', async () => {
    const key = 'request-key';
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(entry));
    await timesheets.createTimesheetEntry(session, input, key);
    expect(apiFetch).toHaveBeenLastCalledWith(session, '/v1/timesheets/entries', {
      method: 'POST',
      headers: { 'idempotency-key': key, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(entry));
    await timesheets.updateTimesheetEntry(session, id, { expectedVersion: 1, entry: input }, key);
    expect(apiFetch).toHaveBeenLastCalledWith(session, '/v1/timesheets/entries/' + id, {
      method: 'PATCH',
      headers: { 'idempotency-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: 1, entry: input }),
    });
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json([entry]));
    await timesheets.submitTimesheetEntries(session, [{ id, expectedVersion: 2 }], key);
    expect(apiFetch).toHaveBeenLastCalledWith(session, '/v1/timesheets/entries/submit', {
      method: 'POST',
      headers: { 'idempotency-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [{ id, expectedVersion: 2 }] }),
    });
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    await timesheets.deleteTimesheetEntry(session, id, 3, key);
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/timesheets/entries/' + id + '?expectedVersion=3',
      { method: 'DELETE', headers: { 'idempotency-key': key } },
    );
  });
  it('forwards the step-up ID token only in the decision header', async () => {
    const body = {
      decision: 'return' as const,
      comment: 'Review time',
      items: [{ approvalRequestId: id, expectedVersion: 4 }],
    };
    vi.mocked(apiFetch).mockResolvedValueOnce(
      Response.json({ results: [{ approvalRequestId: id, outcome: 'done' }] }),
    );
    await timesheets.decideTimesheetEntries(session, body, 'test-token');
    expect(apiFetch).toHaveBeenCalledWith(session, '/v1/timesheets/decisions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bos-id-token': 'test-token' },
      body: JSON.stringify(body),
    });
  });
});
