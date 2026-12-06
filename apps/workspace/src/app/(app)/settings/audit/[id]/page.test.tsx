import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuditEventDto } from '@bos/contracts';

import type { Session } from '@/lib/session';

// One audit event (X-S02): the record before and after the change, side by side, and a link to its whole history.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  usePathname: () => '/settings/audit/42',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const getMe =
  vi.fn<(token: string) => Promise<{ permissions?: { permission: string; scope: string }[] }>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getMe: (session: { accessToken: string }) => getMe(session.accessToken),
}));
const api = vi.hoisted(() => ({
  listAuditEvents: vi.fn(),
  listAuditActions: vi.fn(),
  getAuditEvent: vi.fn(),
  exportAuditCsv: vi.fn(),
}));
vi.mock('@/lib/api-audit', () => api);

const { default: AuditEventPage } = await import('./page');

const event: AuditEventDto = {
  id: '42',
  tenantId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  chainMonth: '2026-11-01',
  seq: 42,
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
  canonical: { before: null, after: null, meta: null },
  ip: '10.0.0.1',
  userAgent: null,
  correlationId: 'req-7',
  prevHash: 'ab',
  hash: 'cd',
};

const render = async (id: string) =>
  renderToStaticMarkup((await AuditEventPage({ params: Promise.resolve({ id }) })) as ReactElement);

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({
    accessToken: 't',
    orgKind: 'staff',
    roles: ['founder'],
  } as Session);
  getMe.mockResolvedValue({ permissions: [{ permission: 'audit.read', scope: 'all' }] });
});

describe('the audit event page', () => {
  it('shows the event with before and after side by side', async () => {
    api.getAuditEvent.mockResolvedValue(event);
    const html = await render('42');
    expect(api.getAuditEvent).toHaveBeenCalledWith(expect.anything(), '42');
    expect(html).toMatch(/<h1[^>]*>approvals\.approve<\/h1>/);
    expect(html).toMatch(/<h2 id="audit-before">Before<\/h2>/);
    expect(html).toMatch(/<h2 id="audit-after">After<\/h2>/);
    expect(text(html)).toContain('"status": "pending"');
    expect(text(html)).toContain('"status": "approved"');
    expect(text(html)).toContain('Record');
    expect(text(html)).toContain('approval_request r1');
    expect(text(html)).toContain('Request id');
    expect(text(html)).toContain('req-7');
    expect(text(html)).toContain('Dev Founder');
    expect(html).toContain(
      '<a href="/settings/audit?entityType=approval_request&amp;entityId=r1">View history</a>',
    );
  });

  it('a missing event is not found', async () => {
    api.getAuditEvent.mockResolvedValue(null);
    await expect(render('42')).rejects.toThrow('NOT_FOUND');

    api.getAuditEvent.mockClear();
    await expect(render('abc')).rejects.toThrow('NOT_FOUND');
    expect(api.getAuditEvent).not.toHaveBeenCalled();
  });
});
