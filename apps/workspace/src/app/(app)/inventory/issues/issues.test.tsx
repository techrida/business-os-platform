import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getGrants: vi.fn(),
  getPermissionCheck: vi.fn(),
  listStockIssues: vi.fn(),
  getStockIssue: vi.fn(),
  listDepartments: vi.fn(),
  listCostCenters: vi.fn(),
  listIssueProjects: vi.fn(),
  listWarehouses: vi.fn(),
}));

vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: (grants: Map<string, string>, grant: string) => grants.has(grant),
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-stock-issues', () => ({
  listStockIssues: mocks.listStockIssues,
  getStockIssue: mocks.getStockIssue,
  listIssueProjects: mocks.listIssueProjects,
}));
vi.mock('@/lib/api-procurement', () => ({
  listDepartments: mocks.listDepartments,
  listCostCenters: mocks.listCostCenters,
}));
vi.mock('@/lib/api-warehouses', () => ({ listWarehouses: mocks.listWarehouses }));
vi.mock('@/components/ui/hub-layout', () => ({
  HubLayout: ({
    title,
    children,
    actions,
  }: {
    title: string;
    children: React.ReactNode;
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
vi.mock('@/components/ui/page', () => ({
  Page: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
  Breadcrumb: ({ items }: { items: { label: string }[] }) => (
    <nav>{items.map((item) => item.label).join(' / ')}</nav>
  ),
  PageHeader: ({
    title,
    status,
    description,
    actions,
  }: {
    title: string;
    status?: React.ReactNode;
    description?: string;
    actions?: React.ReactNode;
  }) => (
    <header>
      <h1>{title}</h1>
      {status}
      {description}
      {actions}
    </header>
  ),
}));
vi.mock('@/components/ui/table', () => ({
  Table: ({ caption, children }: { caption: string; children: React.ReactNode }) => (
    <table aria-label={caption}>{children}</table>
  ),
  Th: ({ children, scope }: { children: React.ReactNode; scope?: string }) => (
    <th scope={scope}>{children}</th>
  ),
  Td: ({ children }: { children: React.ReactNode }) => <td>{children}</td>,
  CellTitle: ({ title, meta }: { title: string; meta: string }) => (
    <span>
      {title} {meta}
    </span>
  ),
}));
vi.mock('@/components/ui/panel', () => ({
  Panel: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
  FactList: ({ facts }: { facts: { label: React.ReactNode; value: React.ReactNode }[] }) => (
    <dl>
      {facts.map((fact, index) => (
        <div key={index}>
          <dt>{fact.label}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  ),
}));
vi.mock('./issues-filters', () => ({ IssuesFilters: () => <div>Issue filters</div> }));
vi.mock('./_components/issue-form', () => ({
  IssueForm: () => (
    <form noValidate>
      <label>Purpose</label>
      <label>Project</label>
      <label>Department</label>
      <label>Warehouse</label>
      <button>Add line</button>
      <button>Post issue</button>
      <button>Save draft</button>
    </form>
  ),
}));
vi.mock('./_components/issue-actions', () => ({
  IssueActions: ({
    view,
  }: {
    view: { can: { post: boolean; discard: boolean; reverse: boolean } };
  }) => (
    <div>
      {view.can.post ? <button>Post issue</button> : null}
      {view.can.discard ? <button>Discard</button> : null}
      {view.can.reverse ? <button>Undo issue</button> : null}
    </div>
  ),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));

const { default: IssuesPage } = await import('./page');
const { default: NewIssuePage } = await import('./new/page');
const { default: StockIssuePage } = await import('./[id]/page');

const ID = '11111111-1111-4111-8111-111111111111';
const listItem = {
  id: ID,
  number: 'ISS-7',
  purpose: 'project',
  projectId: ID,
  projectName: 'Roof repair',
  departmentName: 'Ops',
  warehouseCode: 'MAIN',
  status: 'posted',
  occurredOn: '2026-12-15',
  isReversal: false,
  lineCount: 1,
};
const issueView = (over: Record<string, unknown> = {}) => ({
  id: ID,
  number: null,
  purpose: 'internal_use',
  projectId: null,
  projectName: null,
  departmentName: 'Ops',
  warehouseCode: 'MAIN',
  status: 'draft',
  occurredOn: null,
  isReversal: false,
  costCenterId: null,
  departmentId: ID,
  warehouseId: ID,
  reversesIssueId: null,
  reversesIssueNumber: null,
  reason: null,
  postedAt: null,
  version: 1,
  can: { edit: true, post: true, discard: true, reverse: false },
  lines: [
    {
      id: ID,
      lineNo: 1,
      itemId: ID,
      itemCode: 'CAB',
      itemName: 'Cable',
      tracking: 'none',
      unitCode: 'pcs',
      locationId: ID,
      locationCode: 'MAIN',
      batchId: null,
      batchNo: null,
      quantity: '2.0000',
      reversedQuantity: '0.0000',
      serials: [],
    },
  ],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ roles: ['warehouse'] });
  mocks.getGrants.mockResolvedValue(
    new Map([
      ['inventory.stock.read', 'all'],
      ['inventory.stock.move', 'all'],
    ]),
  );
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.listStockIssues.mockResolvedValue({ items: [listItem], total: 1 });
  mocks.getStockIssue.mockResolvedValue(issueView());
  mocks.listDepartments.mockResolvedValue([{ id: ID, name: 'Ops' }]);
  mocks.listCostCenters.mockResolvedValue([]);
  mocks.listIssueProjects.mockResolvedValue([
    { id: ID, code: 'P-7', name: 'Roof repair', status: 'active' },
  ]);
  mocks.listWarehouses.mockResolvedValue([{ id: ID, code: 'W1', name: 'Main', isDefault: true }]);
});

describe('W4 stock issue pages', () => {
  it('shows the list, columns, and New issue only with the movement grant', async () => {
    const html = renderToStaticMarkup(await IssuesPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Issues');
    expect(html).toContain('Purpose');
    expect(html).toContain('Project');
    expect(html).toContain('Department');
    expect(html).toContain('Status');
    expect(html).toContain('Posted');
    expect(html).toContain('New issue');

    mocks.getGrants.mockResolvedValue(new Map([['inventory.stock.read', 'all']]));
    const withoutMove = renderToStaticMarkup(
      await IssuesPage({ searchParams: Promise.resolve({}) }),
    );
    expect(withoutMove).not.toContain('New issue');
  });

  it('shows empty and no-read states without loading data without permission', async () => {
    mocks.listStockIssues.mockResolvedValue({ items: [], total: 0 });
    expect(renderToStaticMarkup(await IssuesPage({ searchParams: Promise.resolve({}) }))).toContain(
      'No issues yet',
    );
    mocks.getGrants.mockResolvedValue(new Map());
    const denied = renderToStaticMarkup(await IssuesPage({ searchParams: Promise.resolve({}) }));
    expect(denied).toContain('Your roles do not include stock.');
    expect(mocks.listStockIssues).toHaveBeenCalledOnce();
  });

  it('renders the new form for movers and a read-only explanation otherwise', async () => {
    const html = renderToStaticMarkup(
      await NewIssuePage({ searchParams: Promise.resolve({ projectId: ID }) }),
    );
    expect(html).toContain('Purpose');
    expect(html).toContain('Project');
    expect(html).toContain('Department');
    expect(html).toContain('Warehouse');
    expect(html).toContain('Add line');
    expect(html).toContain('Post issue');
    expect(html).toContain('Save draft');
    expect(mocks.listIssueProjects).toHaveBeenCalledWith(expect.anything(), {});

    mocks.getPermissionCheck.mockResolvedValue(() => false);
    expect(
      renderToStaticMarkup(await NewIssuePage({ searchParams: Promise.resolve({}) })),
    ).toContain('Issuing stock is for the warehouse.');
    expect(mocks.listWarehouses).toHaveBeenCalledOnce();
  });

  it('shows draft, posted and reversal issue pages and omits hidden cost', async () => {
    const draft = renderToStaticMarkup(
      await StockIssuePage({ params: Promise.resolve({ id: ID }) }),
    );
    expect(draft).toContain('Draft issue');
    expect(draft).toContain('Post issue');
    expect(draft).toContain('Discard');
    expect(draft).not.toContain('Undo issue');
    expect(draft).not.toContain('<th>Cost</th>');

    mocks.getStockIssue.mockResolvedValueOnce(
      issueView({
        number: 'ISS-7',
        purpose: 'project',
        projectId: ID,
        projectName: 'Roof repair',
        status: 'posted',
        occurredOn: '2026-12-15',
        can: { edit: false, post: false, discard: false, reverse: true },
      }),
    );
    const posted = renderToStaticMarkup(
      await StockIssuePage({ params: Promise.resolve({ id: ID }) }),
    );
    expect(posted).toContain('Issue ISS-7');
    expect(posted).toContain('Undo issue');

    mocks.getStockIssue.mockResolvedValueOnce(
      issueView({
        number: 'ISS-8',
        isReversal: true,
        reversesIssueId: ID,
        reversesIssueNumber: 'ISS-7',
        status: 'posted',
        can: { edit: false, post: false, discard: false, reverse: false },
      }),
    );
    const reversal = renderToStaticMarkup(
      await StockIssuePage({ params: Promise.resolve({ id: ID }) }),
    );
    expect(reversal).toContain('Undo ISS-8');
    expect(reversal).toContain('This puts back the stock of ISS-7.');
  });
});
