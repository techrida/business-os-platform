import { CLOSURE_CHECKLIST_ITEMS, type HandoverDto, type ProjectDto } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from './api';
import { decideHandover, getProject, listHandovers, listProjects } from './api-projects';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const fetchMock = vi.mocked(apiFetch);
const session = { accessToken: 'test-token' } as Session;
const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-11-08T05:45:00.000Z';
const handover: HandoverDto = {
  id: ID,
  salesOrderId: ID,
  quotationId: null,
  customerPartyId: ID,
  status: 'accepted',
  checklist: [],
  proposedProjectManagerUserId: ID,
  submittedAt: NOW,
  submittedByUserId: ID,
  decidedAt: NOW,
  decidedByUserId: ID,
  returnReason: null,
  returnCount: 0,
  projectId: ID,
  version: 2,
};
const project: ProjectDto = {
  id: ID,
  code: 'PR-1',
  name: 'Delivery',
  status: 'draft',
  origin: 'manual',
  type: 'service',
  businessCategory: null,
  customerPartyId: ID,
  customerContactId: null,
  salesOrderId: null,
  quotationId: null,
  handoverId: null,
  projectManagerUserId: ID,
  departmentId: null,
  scope: '',
  plannedStart: null,
  plannedEnd: null,
  contractValue: '0.00',
  currency: 'NPR',
  contractValueNpr: '0.00',
  baselineBudgetApprovedAt: null,
  planVersion: 1,
  cancelledAt: null,
  cancelReason: null,
  team: [],
  closure: CLOSURE_CHECKLIST_ITEMS.map((item) => ({
    item,
    state: 'open',
    waiverApprovalRequestId: null,
    note: null,
    completedAt: null,
    completedByUserId: null,
  })),
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};

beforeEach(() => fetchMock.mockReset());

describe('project API client', () => {
  it('parses the bare project list and total count, forwarding filters', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json([project], { headers: { 'X-Total-Count': '31' } }),
    );
    expect(
      await listProjects(session, {
        status: 'draft',
        projectManagerUserId: ID,
        customerPartyId: ID,
        q: 'A & B',
        sort: 'created',
        dir: 'desc',
        limit: 10,
        offset: 20,
      }),
    ).toEqual({ items: [project], total: 31 });
    expect(fetchMock).toHaveBeenCalledWith(
      session,
      `/v1/projects?status=draft&projectManagerUserId=${ID}&customerPartyId=${ID}&q=A+%26+B&sort=created&dir=desc&limit=10&offset=20`,
      { method: 'GET' },
    );
  });

  it('forwards multiple project statuses through ListProjectsQuerySchema', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json([project], { headers: { 'X-Total-Count': '1' } }),
    );
    expect(await listProjects(session, { status: ['draft', 'active'] })).toEqual({
      items: [project],
      total: 1,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      session,
      '/v1/projects?status=draft%2Cactive&limit=25&offset=0',
      {
        method: 'GET',
      },
    );
  });

  it('parses the handover page and its count', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json([handover], { headers: { 'X-Total-Count': '1' } }),
    );
    expect(await listHandovers(session, { salesOrderId: ID })).toEqual({
      items: [handover],
      total: 1,
    });
    expect(fetchMock).toHaveBeenCalledWith(session, `/v1/handovers?salesOrderId=${ID}`, {
      method: 'GET',
    });
  });

  it.each([undefined, 'bad', '-1', '9007199254740992'])(
    'refuses an invalid count %s',
    async (header) => {
      fetchMock.mockResolvedValueOnce(
        Response.json([], { headers: header === undefined ? {} : { 'X-Total-Count': header } }),
      );
      await expect(listProjects(session)).rejects.toMatchObject({ status: 502 });
    },
  );

  it('fails with 502 on contract drift', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json([{ id: ID }], { headers: { 'X-Total-Count': '1' } }),
    );
    await expect(listProjects(session)).rejects.toMatchObject({ status: 502 });
    fetchMock.mockResolvedValueOnce(new Response('not JSON'));
    await expect(getProject(session, ID)).rejects.toMatchObject({ status: 502 });
  });

  it('forwards a decision with its exact idempotency key', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(handover, { status: 201 }));
    const body = { decision: 'accept', expectedVersion: 1 } as const;
    expect(await decideHandover(session, ID, body, KEY)).toEqual(handover);
    expect(fetchMock).toHaveBeenCalledWith(session, `/v1/handovers/${ID}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': KEY },
      body: JSON.stringify(body),
    });
  });

  it('rejects invalid ids, keys and bodies before sending a request', async () => {
    await expect(getProject(session, 'not-a-uuid')).rejects.toMatchObject({ status: 400 });
    await expect(
      decideHandover(session, ID, { decision: 'accept', expectedVersion: 1 }, ''),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      decideHandover(session, ID, { decision: 'accept', expectedVersion: 0 }, KEY),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
