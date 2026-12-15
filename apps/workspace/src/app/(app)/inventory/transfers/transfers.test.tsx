import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/inventory/transfers',
  useSearchParams: () => new URLSearchParams(),
}));

const state = vi.hoisted(() => ({
  grants: ['inventory.stock.read', 'inventory.stock.move'],
  can: vi.fn(),
}));
const api = vi.hoisted(() => ({
  listWarehouses: vi.fn(),
  listStockTransfers: vi.fn(),
  getStockTransfer: vi.fn(),
}));

vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ accessToken: 'test' }),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(state.grants),
  hasGrant: (grants: string[], grant: string) => grants.includes(grant),
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(state.can) }));
vi.mock('@/lib/api-warehouses', () => ({ listWarehouses: api.listWarehouses }));
vi.mock('@/lib/api-stock-transfers', () => ({
  listStockTransfers: api.listStockTransfers,
  getStockTransfer: api.getStockTransfer,
}));
vi.mock('@/components/ui/hub-layout', () => ({
  HubLayout: ({
    children,
    title,
    actions,
  }: {
    children: React.ReactNode;
    title?: string;
    actions?: React.ReactNode;
  }) => (
    <main>
      <h1>{title}</h1>
      {actions}
      {children}
    </main>
  ),
  HubDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock('./actions', () => ({
  createStockTransferAction: vi.fn(),
  dispatchStockTransferAction: vi.fn(),
  receiveStockTransferAction: vi.fn(),
  cancelStockTransferAction: vi.fn(),
}));

const { default: ListPage } = await import('./page');
const { default: NewPage } = await import('./new/page');
const { default: DetailPage } = await import('./[id]/page');
const ID = '11111111-1111-4111-8111-111111111111';
const LINE_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
const WAREHOUSE_2_ID = '44444444-4444-4444-8444-444444444444';
const LIST_ROW = {
  id: ID,
  number: null,
  fromWarehouseCode: 'W1',
  toWarehouseCode: 'W2',
  status: 'draft',
  dispatchedOn: null,
  receivedOn: null,
  lineCount: 1,
};

const view = (status: 'draft' | 'dispatched' | 'received') => ({
  id: ID,
  number: status === 'draft' ? null : 'TRF-2026-00001',
  fromWarehouseCode: 'W1',
  toWarehouseCode: 'W2',
  status,
  dispatchedOn: status === 'draft' ? null : '2026-12-15',
  receivedOn: status === 'received' ? '2026-12-15' : null,
  fromWarehouseId: WAREHOUSE_ID,
  toWarehouseId: WAREHOUSE_2_ID,
  note: null,
  version: 1,
  lines: [
    {
      id: LINE_ID,
      lineNo: 1,
      itemId: ID,
      itemCode: 'CAB',
      itemName: 'Cable',
      tracking: 'none',
      unitCode: 'pc',
      fromLocationId: WAREHOUSE_ID,
      fromLocationCode: 'MAIN',
      toLocationId: status === 'received' ? WAREHOUSE_2_ID : null,
      toLocationCode: status === 'received' ? 'MAIN2' : null,
      batchId: null,
      batchNo: null,
      quantity: '1.0000',
      serials: [],
    },
  ],
  can: {
    edit: status === 'draft',
    dispatch: status === 'draft',
    receive: status === 'dispatched',
    cancel: status === 'draft',
  },
});

const html = (value: React.ReactElement) => renderToStaticMarkup(value);

beforeEach(() => {
  vi.clearAllMocks();
  state.grants = ['inventory.stock.read', 'inventory.stock.move'];
  state.can.mockImplementation((grant: string) => state.grants.includes(grant));
  api.listWarehouses.mockResolvedValue([
    { id: WAREHOUSE_ID, code: 'W1', name: 'Main', isDefault: true },
    { id: WAREHOUSE_2_ID, code: 'W2', name: 'Second', isDefault: false },
  ]);
  api.listStockTransfers.mockResolvedValue({ items: [LIST_ROW], total: 1 });
  api.getStockTransfer.mockImplementation((_session: unknown, _id: string) =>
    Promise.resolve(view('draft')),
  );
});

describe('W4 stock transfer pages', () => {
  it('shows the transfer columns, filters, and new action only for a mover', async () => {
    const output = html(await ListPage({ searchParams: Promise.resolve({}) }));
    for (const label of [
      'Transfers',
      'Number',
      'From',
      'To',
      'Status',
      'Dispatched',
      'Received',
      'New transfer',
    ]) {
      expect(output).toContain(label);
    }
    state.grants = ['inventory.stock.read'];
    const reader = html(await ListPage({ searchParams: Promise.resolve({}) }));
    expect(reader).not.toContain('New transfer');
  });

  it('shows the empty state and refuses staff without stock access', async () => {
    api.listStockTransfers.mockResolvedValue({ items: [], total: 0 });
    expect(html(await ListPage({ searchParams: Promise.resolve({}) }))).toContain(
      'No transfers yet',
    );
    state.grants = [];
    const denied = html(await ListPage({ searchParams: Promise.resolve({}) }));
    expect(denied).toContain('Your roles do not include stock.');
    expect(api.listStockTransfers).toHaveBeenCalledOnce();
  });

  it('shows the new transfer form and its move-access guard', async () => {
    const output = html(await NewPage());
    for (const label of ['From warehouse', 'To warehouse', 'Add line', 'Dispatch', 'Save draft']) {
      expect(output).toContain(label);
    }
    state.grants = ['inventory.stock.read'];
    expect(html(await NewPage())).toContain('Moving stock is for the warehouse.');
  });

  it('offers draft and receive actions only for the matching transfer state', async () => {
    let output = html(await DetailPage({ params: Promise.resolve({ id: ID }) }));
    expect(output).toContain('Draft transfer');
    expect(output).toContain('>Dispatch</button>');
    expect(output).toContain('>Cancel</button>');
    expect(output).not.toContain('>Receive</button>');
    api.getStockTransfer.mockImplementationOnce(() => Promise.resolve(view('dispatched')));
    output = html(await DetailPage({ params: Promise.resolve({ id: ID }) }));
    expect(output).toContain('Transfer TRF-2026-00001');
    expect(output).toContain('In transit');
    expect(output).toContain('>Receive</button>');
    expect(output).not.toContain('>Dispatch</button>');
    api.getStockTransfer.mockImplementationOnce(() => Promise.resolve(view('received')));
    output = html(await DetailPage({ params: Promise.resolve({ id: ID }) }));
    expect(output).not.toContain('>Dispatch</button>');
    expect(output).not.toContain('>Receive</button>');
    expect(output).not.toContain('>Cancel</button>');
  });
});
