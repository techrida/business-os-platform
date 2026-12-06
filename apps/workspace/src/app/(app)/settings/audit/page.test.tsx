import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuditEventDto } from '@bos/contracts';

import type { Session } from '@/lib/session';

// Settings > Audit log (X-S02): every event newest first, filtered from the URL, paged by the API's opaque cursor
// (R-39), with Export CSV for audit.export holders only.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/audit',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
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
// The filter bar is a client component that needs the app router; the browser test covers it.
vi.mock('./_components/audit-filters', () => ({ AuditFilters: () => null }));

const { default: AuditLogPage } = await import('./page');
const { ApiError } = await import('@/lib/api');

function event(id: string, over: Partial<AuditEventDto> = {}): AuditEventDto {
  return {
    id,
    tenantId: '11111111-1111-4111-8111-111111111111',
    organizationId: '22222222-2222-4222-8222-222222222222',
    chainMonth: '2026-11-01',
    seq: Number(id),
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
    ip: null,
    userAgent: null,
    correlationId: 'c1',
    prevHash: 'ab',
    hash: 'cd',
    ...over,
  };
}

const grants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});

const render = async (params: Record<string, string> = {}) =>
  renderToStaticMarkup(
    (await AuditLogPage({ searchParams: Promise.resolve(params) })) as ReactElement,
  );

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
const hrefs = (html: string) =>
  [...html.matchAll(/href="([^"]*)"/g)].map((m) => (m[1] ?? '').replace(/&amp;/g, '&'));
const linkTo = (html: string, label: string) =>
  [...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)]
    .filter((m) => m[2] === label)
    .map((m) => (m[1] ?? '').replace(/&amp;/g, '&'));

const EMPTY_TITLES = [
  'Nothing recorded yet',
  'No events match these filters',
  'No older events',
  'No events you may see on this page',
];

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({
    accessToken: 't',
    orgKind: 'staff',
    roles: ['founder'],
  } as Session);
  getMe.mockResolvedValue(grants('audit.read'));
  api.listAuditEvents.mockResolvedValue({ items: [], nextCursor: null });
  api.listAuditActions.mockResolvedValue(['approvals.approve']);
});

describe('the audit log page', () => {
  it('lists events newest first with the five columns', async () => {
    api.listAuditEvents.mockResolvedValue({
      items: [event('42'), event('41', { action: 'memos.submit', before: null, after: { a: 1 } })],
      nextCursor: null,
    });
    const html = await render();
    expect(html).toContain('<caption class="sr-only">Audit events, newest first</caption>');
    const headers = [...html.matchAll(/<th[^>]*scope="col"[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
    expect(headers).toEqual(['When', 'Who', 'Action', 'Record', 'Summary']);
    expect(hrefs(html)).toContain('/settings/audit/42');
    expect(html.indexOf('/settings/audit/42')).toBeLessThan(html.indexOf('/settings/audit/41'));
    expect(text(html)).toContain('Dev Founder');
    expect(text(html)).toContain('approvals.approve');
    expect(text(html)).toContain('Changed: status');
    expect(text(html)).toContain('Created');
    expect(linkTo(html, 'Dev Founder')[0]).toBe('/settings/audit?actorId=u1');
    expect(linkTo(html, 'approval_request')[0]).toBe(
      '/settings/audit?entityType=approval_request&entityId=r1',
    );
  });

  it('Export CSV shows only with audit.export', async () => {
    api.listAuditEvents.mockResolvedValue({ items: [event('42')], nextCursor: null });
    expect(await render()).not.toContain('Export CSV');
    getMe.mockResolvedValue(grants('audit.read', 'audit.export'));
    expect(await render()).toContain('Export CSV');
  });

  it("passes the URL filters to the API and offers older events from the API's cursor", async () => {
    const params = { actorId: 'u1', action: 'approvals.approve', from: '2026-11-01' };
    const page = (count: number, nextCursor: string | null) => ({
      items: Array.from({ length: count }, (_, i) => event(String(100 - i))),
      nextCursor,
    });

    api.listAuditEvents.mockResolvedValue(page(25, 'YTE6MTA'));
    let html = await render(params);
    expect(api.listAuditEvents).toHaveBeenCalledWith(expect.anything(), {
      from: '2026-11-01T00:00:00+05:45',
      actorId: 'u1',
      action: 'approvals.approve',
      limit: 25,
    });
    expect(html.match(/<tr/g)).toHaveLength(26);
    expect(linkTo(html, 'Show older events')[0]).toContain('cursor=YTE6MTA');

    api.listAuditEvents.mockResolvedValue(page(24, 'YTE6MTA'));
    html = await render(params);
    expect(linkTo(html, 'Show older events')[0]).toContain('cursor=YTE6MTA');

    api.listAuditEvents.mockResolvedValue(page(25, null));
    html = await render(params);
    expect(linkTo(html, 'Show older events')).toEqual([]);
  });

  it('a record filter says whose history this is', async () => {
    api.listAuditEvents.mockResolvedValue({ items: [event('42')], nextCursor: null });
    const html = await render({ entityType: 'approval_request', entityId: 'r1' });
    expect(text(html)).toContain('Showing the history of approval_request r1.');
    expect(linkTo(html, 'Show all events')).toEqual(['/settings/audit']);
  });

  it('empty states say why', async () => {
    let html = await render();
    expect(text(html)).toContain('Nothing recorded yet');
    expect(text(html)).not.toContain('Clear filters');

    html = await render({ action: 'approvals.approve' });
    expect(text(html)).toContain('No events match these filters');
    expect(linkTo(html, 'Clear filters')).toEqual(['/settings/audit']);

    html = await render({ cursor: 'YTE6MTA' });
    expect(text(html)).toContain('No older events');
    expect(linkTo(html, 'Back to the newest')).toEqual(['/settings/audit']);
  });

  it('a failed read shows an error, not an empty list', async () => {
    api.listAuditEvents.mockRejectedValue(new ApiError(500, 'x'));
    const html = await render();
    expect(text(html)).toContain('The platform API did not answer as expected.');
    for (const title of EMPTY_TITLES) expect(text(html)).not.toContain(title);
    expect(html).not.toContain('<table');
  });

  it('follows the cursor across a page whose events were all withheld', async () => {
    api.listAuditEvents
      .mockResolvedValueOnce({ items: [], nextCursor: 'YTE6NTA' })
      .mockResolvedValueOnce({ items: [event('7')], nextCursor: null });
    const html = await render();
    expect(api.listAuditEvents).toHaveBeenCalledTimes(2);
    expect(api.listAuditEvents).toHaveBeenLastCalledWith(expect.anything(), {
      cursor: 'YTE6NTA',
      limit: 25,
    });
    expect(hrefs(html)).toContain('/settings/audit/7');
    for (const title of EMPTY_TITLES) expect(text(html)).not.toContain(title);
    expect(linkTo(html, 'Show older events')).toEqual([]);
  });

  it('stops after ten extra reads and still offers older events', async () => {
    api.listAuditEvents.mockResolvedValue({ items: [], nextCursor: 'YTE6NTA' });
    const html = await render();
    expect(api.listAuditEvents).toHaveBeenCalledTimes(11);
    expect(text(html)).toContain('No events you may see on this page');
    expect(linkTo(html, 'Show older events')[0]).toContain('cursor=YTE6NTA');
    for (const title of EMPTY_TITLES.slice(0, 3)) expect(text(html)).not.toContain(title);
  });
});
