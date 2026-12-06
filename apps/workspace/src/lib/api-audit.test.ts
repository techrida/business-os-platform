import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuditEventDto } from '@bos/contracts';

import { ApiError, apiFetch } from './api';
import { exportAuditCsv, getAuditEvent, listAuditActions, listAuditEvents } from './api-audit';
import type { Session } from './session';

// Settings > Audit log (X-S02): the workspace client of the audit routes X-S01 serves.

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const session = { roles: ['founder'] } as Session;

const event: AuditEventDto = {
  id: '41',
  tenantId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  chainMonth: '2026-11-01',
  seq: 7,
  occurredAt: '2026-11-20T04:00:00.000Z',
  actorKind: 'user',
  actorId: 'u1',
  actorDisplayName: 'Dev Founder',
  action: 'approvals.approve',
  entityType: 'approval_request',
  entityId: 'r1',
  before: { status: 'pending' },
  after: { status: 'approved' },
  meta: null,
  canonical: { before: '{"status": "pending"}', after: '{"status": "approved"}', meta: null },
  ip: null,
  userAgent: null,
  correlationId: 'c1',
  prevHash: 'ab',
  hash: 'cd',
};

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  vi
    .mocked(apiFetch)
    .mockImplementation(() =>
      Promise.resolve(
        new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }),
      ),
    );

beforeEach(() => vi.clearAllMocks());

describe('audit client', () => {
  it('listAuditEvents asks newest first with only the given filters', async () => {
    reply({ items: [event], nextCursor: 'YTE6NDE' });
    const page = await listAuditEvents(session, {
      actorId: 'u1',
      action: 'approvals.approve',
      cursor: 'YTE6NDI',
      limit: 25,
    });
    expect(vi.mocked(apiFetch).mock.calls[0]?.[1]).toBe(
      '/v1/audit?order=desc&limit=25&actorId=u1&action=approvals.approve&cursor=YTE6NDI',
    );
    expect(page).toEqual({ items: [event], nextCursor: 'YTE6NDE' });

    reply({ items: [event] });
    await expect(listAuditEvents(session, { limit: 25 })).rejects.toBeInstanceOf(ApiError);
  });

  it('getAuditEvent returns null on 404', async () => {
    reply({}, 404);
    expect(await getAuditEvent(session, '41')).toBeNull();

    reply(event);
    expect(await getAuditEvent(session, '41')).toEqual(event);
    expect(vi.mocked(apiFetch).mock.calls.at(-1)?.[1]).toBe('/v1/audit/events/41');
  });

  it('listAuditActions returns the action names', async () => {
    reply({ actions: ['a', 'b'] });
    expect(await listAuditActions(session)).toEqual(['a', 'b']);
    expect(vi.mocked(apiFetch).mock.calls[0]?.[1]).toBe('/v1/audit/actions');
  });

  it('exportAuditCsv posts the filters as JSON and returns the response unread', async () => {
    reply('id,occurred_at\n', 200, { 'x-bos-export-truncated': 'true' });
    const res = await exportAuditCsv(session, { actorId: 'u1' });
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(session, '/v1/audit/exports', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"actorId":"u1"}',
    });
    expect(res.headers.get('x-bos-export-truncated')).toBe('true');
    expect(res.bodyUsed).toBe(false);
    expect(await res.text()).toBe('id,occurred_at\n');
  });

  it('a refused export throws ApiError with the status', async () => {
    reply({ error: { message: 'no' } }, 403);
    const err: unknown = await exportAuditCsv(session, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(403);
  });
});
