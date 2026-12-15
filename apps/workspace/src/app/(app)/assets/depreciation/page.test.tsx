import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  listDepreciationRuns: vi.fn(),
  listFiscalYears: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-asset-depreciation', () => ({
  listDepreciationRuns: mocks.listDepreciationRuns,
}));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/display-settings', () => ({ getNumberSystems: () => undefined }));
vi.mock('./run-form', () => ({ RunForm: () => <button>Run</button> }));

import Page from './page';

const session = { accessToken: 'test', orgKind: 'staff', roles: ['finance'] } as never;
const run = {
  id: '11111111-1111-4111-8111-111111111111',
  fiscalPeriodId: '22222222-2222-4222-8222-222222222222',
  status: 'pending_approval',
  isTrial: true,
  approvalRequestId: null,
  preparedBy: '33333333-3333-4333-8333-333333333333',
  postedAt: null,
  totalNpr: '1000.00',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  periodName: 'Mangsir 2083',
  lineCount: 1,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getPermissionCheck.mockResolvedValue((permission: string) => permission === 'asset.read');
  mocks.listDepreciationRuns.mockResolvedValue({ items: [run], total: 1 });
  mocks.listFiscalYears.mockResolvedValue([]);
});

describe('depreciation run list page', () => {
  it('shows the run list and offers Run only with asset.depreciate', async () => {
    mocks.getPermissionCheck.mockResolvedValue(
      (permission: string) => permission === 'asset.read' || permission === 'asset.depreciate',
    );
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Period');
    expect(html).toContain('Status');
    expect(html).toContain('Trial');
    expect(html).toContain('Assets');
    expect(html).toContain('Total');
    expect(html).toContain('Run');
    expect(html).toContain('Waiting for approval');
    expect(mocks.listFiscalYears).toHaveBeenCalledOnce();
  });

  it('hides Run when the caller cannot depreciate and renders the empty state', async () => {
    mocks.listDepreciationRuns.mockResolvedValue({ items: [], total: 0 });
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('No depreciation runs yet.');
    expect(html).not.toContain('>Run<');
    expect(mocks.listFiscalYears).not.toHaveBeenCalled();
  });
});
