import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ notFound: vi.fn() }));
const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  getDepreciationRun: vi.fn(),
  loadRecordApproval: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-asset-depreciation', () => ({ getDepreciationRun: mocks.getDepreciationRun }));
vi.mock('@/lib/record-approval.server', () => ({ loadRecordApproval: mocks.loadRecordApproval }));
vi.mock('@/lib/display-settings', () => ({ getNumberSystems: () => undefined }));
vi.mock('@/components/ui/record-approval-panel', () => ({
  RecordApprovalPanel: () => <aside>Approval</aside>,
}));
vi.mock('./run-actions', () => ({
  RunActions: ({ run, canRun }: { run: { status: string }; canRun: boolean }) =>
    canRun && run.status === 'draft' ? (
      <button>Submit</button>
    ) : canRun && run.status === 'posted' ? (
      <button>Reverse</button>
    ) : null,
}));

import Page from './page';

const session = { accessToken: 'test', orgKind: 'staff', roles: ['finance'] } as never;
const line = {
  id: '44444444-4444-4444-8444-444444444444',
  runId: '11111111-1111-4111-8111-111111111111',
  assetId: '55555555-5555-4555-8555-555555555555',
  assetClassId: '66666666-6666-4666-8666-666666666666',
  costCenterId: null,
  openingNbv: '120000.00',
  amount: '3333.33',
  closingNbv: '116666.67',
  createdAt: '2026-12-01T00:00:00.000Z',
  assetNumber: 'FA-2083/84-000001',
  assetName: 'Laptop',
};
const run = {
  id: line.runId,
  fiscalPeriodId: '22222222-2222-4222-8222-222222222222',
  status: 'draft',
  isTrial: true,
  approvalRequestId: null,
  preparedBy: '33333333-3333-4333-8333-333333333333',
  postedAt: null,
  totalNpr: '3333.33',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  periodName: 'Mangsir 2083',
  lineCount: 1,
  lines: [line],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getPermissionCheck.mockResolvedValue(
    (permission: string) => permission === 'asset.read' || permission === 'asset.depreciate',
  );
  mocks.getDepreciationRun.mockResolvedValue(run);
  mocks.loadRecordApproval.mockResolvedValue({ approval: null, canDecide: false });
});

describe('depreciation run detail page', () => {
  it('shows lines and Submit for a draft run, and Reverse for a posted run', async () => {
    const draft = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: run.id }) }));
    expect(draft).toContain('Asset');
    expect(draft).toContain('Opening value');
    expect(draft).toContain('Depreciation');
    expect(draft).toContain('Closing value');
    expect(draft).toContain('Laptop');
    expect(draft).toContain('Submit');
    expect(draft).not.toContain('Reverse');

    mocks.getDepreciationRun.mockResolvedValue({
      ...run,
      status: 'posted',
      postedAt: '2026-12-01T00:00:00.000Z',
    });
    const posted = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: run.id }) }));
    expect(posted).toContain('Reverse');
    expect(posted).not.toContain('Submit');
  });

  it('hides write actions when asset.depreciate is missing', async () => {
    mocks.getPermissionCheck.mockResolvedValue((permission: string) => permission === 'asset.read');
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: run.id }) }));
    expect(html).not.toContain('Submit');
    expect(html).not.toContain('Reverse');
  });
});
