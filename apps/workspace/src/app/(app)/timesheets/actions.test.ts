import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import {
  decideEntriesAction,
  projectOptionsAction,
  saveEntryAction,
  workItemsAction,
} from './actions';
import type { TimesheetEntryInput } from '@bos/contracts';

const calls = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  submit: vi.fn(),
  decide: vi.fn(),
  listProjects: vi.fn(),
  listWorkItems: vi.fn(),
  grants: vi.fn(),
  peekSession: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ id: 'session', accessToken: 'test' }),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: calls.grants,
  hasGrant: (grants: Map<string, string>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: () => Promise.resolve({ id: 'staff' }) }));
vi.mock('@/lib/session', () => ({ peekSession: calls.peekSession }));
vi.mock('@/lib/api-pm', () => ({ listWorkItems: calls.listWorkItems }));
vi.mock('@/lib/api-timesheets', () => ({
  createTimesheetEntry: calls.create,
  updateTimesheetEntry: calls.update,
  deleteTimesheetEntry: calls.remove,
  submitTimesheetEntries: calls.submit,
  decideTimesheetEntries: calls.decide,
  listTimesheetProjects: calls.listProjects,
}));
const id = '11111111-1111-4111-8111-111111111111';
const input: TimesheetEntryInput = {
  projectId: id,
  workDate: '2026-12-01',
  unit: 'half_day',
  quantity: '1',
  billable: true,
  description: 'Design',
};
beforeEach(() => {
  vi.clearAllMocks();
  calls.grants.mockResolvedValue(
    new Map([
      ['timesheet.read', 'own'],
      ['timesheet.write', 'own'],
      ['timesheet.submit', 'own'],
    ]),
  );
  calls.peekSession.mockResolvedValue({ idToken: 'test-id-token' });
});
describe('Timesheet server actions', () => {
  it('passes the requester version and session ID token to the bulk decision client, without returning a token', async () => {
    const body = {
      decision: 'return' as const,
      comment: 'Add meeting notes',
      items: [{ approvalRequestId: id, expectedVersion: 7 }],
    };
    const result = { results: [{ approvalRequestId: id, outcome: 'done' }] };
    calls.decide.mockResolvedValue(result);
    expect(await decideEntriesAction(body)).toEqual({ result });
    expect(calls.peekSession).toHaveBeenCalledWith('session');
    expect(calls.decide).toHaveBeenCalledWith(
      { id: 'session', accessToken: 'test' },
      body,
      'test-id-token',
    );
    expect(await decideEntriesAction({ ...body, comment: '  ' })).toHaveProperty('error');
    expect(calls.decide).toHaveBeenCalledTimes(1);
  });
  it('saves a draft and patches its exact version, using the supplied request key', async () => {
    expect(await saveEntryAction(input, id)).toEqual({ ok: true });
    expect(calls.create).toHaveBeenCalledWith(expect.anything(), input, id);
    expect(await saveEntryAction(input, id, { id, version: 3 })).toEqual({ ok: true });
    expect(calls.update).toHaveBeenCalledWith(
      expect.anything(),
      id,
      { expectedVersion: 3, entry: input },
      id,
    );
  });
  it('rejects writes without the live grant', async () => {
    calls.grants.mockResolvedValue(new Map([['timesheet.read', 'own']]));
    expect(await saveEntryAction(input, id)).toHaveProperty('error');
    expect(calls.create).not.toHaveBeenCalled();
  });
  it('keeps work item optional when the project work item read returns 403', async () => {
    calls.listWorkItems.mockRejectedValue(new ApiError(403, 'Forbidden'));
    expect(await workItemsAction(id)).toEqual({ items: [] });
  });
  it('searches loggable projects and offers only the ones the staff member manages or belongs to', async () => {
    calls.listProjects.mockResolvedValue([
      { id: 'managed', code: 'PRJ-01', name: 'Alpha', projectManagerUserId: 'staff', team: [] },
      {
        id: 'member',
        code: 'PRJ-02',
        name: 'Alpha second',
        projectManagerUserId: 'other',
        team: [{ userId: 'staff' }],
      },
      {
        id: 'unrelated',
        code: 'PRJ-03',
        name: 'Alpha third',
        projectManagerUserId: 'other',
        team: [],
      },
    ]);
    expect(await projectOptionsAction('Alpha')).toEqual({
      items: [
        { id: 'managed', label: 'PRJ-01 — Alpha' },
        { id: 'member', label: 'PRJ-02 — Alpha second' },
      ],
    });
    expect(calls.listProjects).toHaveBeenCalledWith(expect.anything(), { q: 'Alpha' });
  });
});
