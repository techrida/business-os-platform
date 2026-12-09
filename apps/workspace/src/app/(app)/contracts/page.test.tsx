import type { ContractListItem } from '@bos/contracts';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import ContractsPage from './page';

const mocks = vi.hoisted(() => ({
  listContracts: vi.fn(),
  allowed: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({}) }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve(mocks.allowed),
}));
vi.mock('@/lib/api-contracts', () => ({ listContracts: mocks.listContracts }));
vi.mock('@/lib/display-settings', () => ({
  getNumberSystems: () => Promise.resolve(DEFAULT_NUMBER_SYSTEMS),
}));
vi.mock('@/components/p2/quotations/api', () => ({ listQuotations: () => Promise.resolve([]) }));
vi.mock('@/components/p2/customers/api', () => ({
  listCustomers: () => Promise.resolve({ items: [] }),
}));
vi.mock('@/lib/api-templates', () => ({ listDocumentTemplates: () => Promise.resolve([]) }));
vi.mock('./actions', () => ({ createContractAction: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/contracts',
  useSearchParams: () => new URLSearchParams(),
}));

const item: ContractListItem = {
  id: '11111111-1111-4111-8111-111111111111',
  number: 'CON-1',
  title: 'NDA',
  contractType: 'nda',
  status: 'draft',
  versionStatus: 'pending_approval',
  customer: { id: '22222222-2222-4222-8222-222222222222', name: 'Acme' },
  currency: null,
  amount: null,
  signedAt: null,
  effectiveTo: null,
  ownerName: 'Sales',
};
const render = async () =>
  renderToStaticMarkup(await ContractsPage({ searchParams: Promise.resolve({}) }));

beforeEach(() => {
  mocks.allowed.mockReset().mockReturnValue(true);
  mocks.listContracts.mockReset().mockResolvedValue({
    items: [
      item,
      {
        ...item,
        id: '33333333-3333-4333-8333-333333333333',
        number: 'CON-2',
        amount: '50.00',
        currency: 'NPR',
      },
    ],
    total: 2,
  });
});

it('lists contracts with the ledger columns and shows New contract only with draft permission', async () => {
  const html = await render();
  const columns = [...html.matchAll(/<th\b[^>]*>([^<]+)<\/th>/g)].map((m) => m[1]);
  expect(columns).toEqual(['Number', 'Customer', 'Type', 'Status', 'Value', 'Signed', 'Ends']);
  expect(html).toContain('CON-1');
  expect(html).toContain('CON-2');
  expect(html).toContain('—');
  expect(html).toContain('>New contract<');
  mocks.allowed.mockImplementation((p: string) => p !== 'contract.draft');
  expect(await render()).not.toContain('>New contract<');
});

it('shows an unfiltered empty list', async () => {
  mocks.listContracts.mockResolvedValue({ items: [], total: 0 });
  expect(await render()).toContain('No contracts yet.');
});
