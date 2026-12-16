import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import { CONTRACT_ID, contractOf, versionOf } from '../_components/fixture';
import ContractPage from './page';

const mocks = vi.hoisted(() => ({
  getContract: vi.fn(),
  getSignerCandidates: vi.fn(),
  getSetting: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({}) }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve(() => true),
}));
vi.mock('@/lib/api-contracts', () => ({
  getContract: mocks.getContract,
  getSignerCandidates: mocks.getSignerCandidates,
}));
vi.mock('@/lib/api-admin', () => ({ getSetting: mocks.getSetting }));
vi.mock('@/lib/display-settings', () => ({
  getNumberSystems: () => Promise.resolve(DEFAULT_NUMBER_SYSTEMS),
}));
vi.mock('@/lib/record-approval.server', () => ({
  loadRecordApproval: () => Promise.resolve({ approval: 'failed', canDecide: false }),
}));
vi.mock('@/components/ui/record-comments/record-comments', () => ({
  RecordComments: ({ subjectType, subjectId }: { subjectType: string; subjectId: string }) => (
    <div data-subject-type={subjectType} data-subject-id={subjectId} />
  ),
}));
vi.mock('./actions', () => ({
  saveClausesAction: vi.fn(),
  submitContractAction: vi.fn(),
  discardContractAction: vi.fn(),
  reviseContractAction: vi.fn(),
  terminateContractAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: vi.fn() }),
}));

const render = async () =>
  renderToStaticMarkup(
    await ContractPage({
      params: Promise.resolve({ id: CONTRACT_ID }),
      searchParams: Promise.resolve({}),
    }),
  );

beforeEach(() => {
  mocks.notFound.mockReset().mockImplementation(() => {
    throw new Error('not found');
  });
  mocks.getContract.mockReset().mockResolvedValue(contractOf());
  mocks.getSignerCandidates.mockReset().mockResolvedValue({ customer: [], company: [] });
  mocks.getSetting.mockReset().mockResolvedValue({ value: true });
});

it('shows the contract cards, approval when submitted and comments', async () => {
  mocks.getContract.mockResolvedValue(
    contractOf({
      currentVersion: versionOf({ approvalRequestId: '33333333-3333-4333-8333-333333333333' }),
    }),
  );
  const html = await render();
  for (const title of ['Clauses', 'Document', 'Versions', 'Approval']) {
    expect(html).toContain('>' + title + '</h2>');
  }
  expect(html).toContain('data-subject-type="contract"');
  expect(html).toContain('data-subject-id="' + CONTRACT_ID + '"');
  mocks.getContract.mockResolvedValue(contractOf());
  expect(await render()).not.toContain('>Approval</h2>');
});

it('renders the not-found boundary for absent records', async () => {
  mocks.getContract.mockRejectedValue(new ApiError(404, '', {}));
  await expect(render()).rejects.toThrow('not found');
  expect(mocks.notFound).toHaveBeenCalledOnce();
});
