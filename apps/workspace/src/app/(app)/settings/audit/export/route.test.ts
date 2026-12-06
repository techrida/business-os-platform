import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

// The audit log CSV (X-S02): only for audit.export, the filters reach the API, and a cut-short export is flagged.

vi.mock('server-only', () => ({}));
const routeSession = vi.hoisted(() => vi.fn<() => Promise<Session | Response>>());
vi.mock('@/lib/bff', async (original) => ({
  ...(await original<typeof import('@/lib/bff')>()),
  routeSession,
}));
const grants = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants.list),
  hasGrant: (list: string[], permission: string) => list.includes(permission),
}));
const api = vi.hoisted(() => ({ exportAuditCsv: vi.fn() }));
vi.mock('@/lib/api-audit', () => api);

const { GET } = await import('./route');
const { ApiError } = await import('@/lib/api');

const REFUSAL = 'Your roles do not include exporting the audit log.';

beforeEach(() => {
  vi.clearAllMocks();
  routeSession.mockResolvedValue({ accessToken: 't', orgKind: 'staff', roles: [] } as unknown as Session);
  grants.list = ['audit.export'];
});

describe('GET /settings/audit/export', () => {
  it('refuses without audit.export', async () => {
    grants.list = [];
    const res = await GET(new Request('https://app.test/settings/audit/export'));
    expect(res.status).toBe(403);
    expect(await res.text()).toBe(REFUSAL);
    expect(api.exportAuditCsv).not.toHaveBeenCalled();
  });

  it('streams the CSV with the filters and passes the cut-short flag', async () => {
    api.exportAuditCsv.mockResolvedValue(
      new Response('id\n', {
        headers: {
          'x-bos-export-truncated': 'true',
          'content-disposition': 'attachment; filename="audit-log.csv"',
        },
      }),
    );
    const res = await GET(
      new Request('https://app.test/settings/audit/export?actorId=u1&from=2026-11-01'),
    );
    expect(api.exportAuditCsv).toHaveBeenCalledWith(expect.anything(), {
      actorId: 'u1',
      from: '2026-11-01T00:00:00+05:45',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('x-bos-export-truncated')).toBe('true');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="audit-log.csv"');
    expect(await res.text()).toBe('id\n');
  });

  it('leaves the cut-short flag off a complete export', async () => {
    api.exportAuditCsv.mockResolvedValue(new Response('id\n'));
    const res = await GET(new Request('https://app.test/settings/audit/export'));
    expect(res.headers.get('x-bos-export-truncated')).toBeNull();
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="audit-log.csv"');
  });

  it('a failed export is a plain sentence', async () => {
    api.exportAuditCsv.mockRejectedValue(new ApiError(500, 'x'));
    const failed = await GET(new Request('https://app.test/settings/audit/export'));
    expect(failed.status).toBe(502);
    expect(await failed.text()).toBe('The export could not be made. Try again.');

    api.exportAuditCsv.mockRejectedValue(new ApiError(403, 'x'));
    const refused = await GET(new Request('https://app.test/settings/audit/export'));
    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe(REFUSAL);
  });
});
