import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const held = vi.hoisted(() => new Set<string>());
const api = vi.hoisted(() => ({
  getBankBook: vi.fn(),
  listBankAccounts: vi.fn(),
  listBankEntries: vi.fn(),
  listCheques: vi.fn(),
}));
const session = { accessToken: 'staff-token', orgKind: 'staff', roles: ['accountant'] };
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(held),
  hasGrant: (grants: Set<string>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/api-bank', () => api);
vi.mock('./_components/bank-entry-dialog', () => ({ BankEntryDialog: () => null }));
vi.mock('./_components/pending-entries', () => ({ PendingEntries: () => null }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));

const { default: BankPage } = await import('./page');
const { default: BankAccountPage } = await import('./[accountId]/page');

const ID = '11111111-1111-4111-8111-111111111111';
const book = {
  account: {
    kind: 'cash',
    id: ID,
    name: 'Petty cash',
    currency: 'NPR',
    bookBalance: '0.00',
    bookBalanceNpr: '0.00',
    lastReconciledOn: null,
    isPayrollAccount: false,
    linked: false,
  },
  opening: '0.00',
  closing: '0.00',
  lines: [],
  total: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  held.clear();
  api.listBankAccounts.mockResolvedValue([]);
  api.listBankEntries.mockResolvedValue({ items: [], total: 0 });
  api.getBankBook.mockResolvedValue(book);
  api.listCheques.mockResolvedValue({ items: [], total: 0 });
});

it('W5 shows the title, columns, empty state and no-permission notice', async () => {
  expect(renderToStaticMarkup(await BankPage())).toContain(
    'Your roles do not include bank and cash accounts.',
  );
  expect(api.listBankAccounts).not.toHaveBeenCalled();

  held.add('bank.read');
  api.listBankAccounts.mockResolvedValue([
    {
      kind: 'cash',
      id: ID,
      name: 'Petty cash',
      currency: 'NPR',
      bookBalance: '0.00',
      bookBalanceNpr: '0.00',
      lastReconciledOn: null,
      isPayrollAccount: false,
      linked: true,
    },
  ]);
  const html = renderToStaticMarkup(await BankPage());
  for (const label of ['Bank and cash', 'Account', 'Currency', 'Book balance', 'Last reconciled'])
    expect(html).toContain(label);
  expect(html).not.toContain('No bank or cash accounts yet');
  api.listBankAccounts.mockResolvedValue([]);
  expect(renderToStaticMarkup(await BankPage())).toContain('No bank or cash accounts yet');
});

it('W6 offers cheque details only for bank accounts and explains an unlinked cash book', async () => {
  held.add('bank.read');
  const html = renderToStaticMarkup(
    await BankAccountPage({
      params: Promise.resolve({ accountId: ID }),
      searchParams: Promise.resolve({ kind: 'cash' }),
    }),
  );
  expect(html).toContain('This account is not linked to a ledger account yet');
  expect(html).not.toContain('Cheque register');
});

/** Source files below a directory, excluding tests. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

it('W9 no bank or unassigned-receipts page reloads the whole document', () => {
  const app = join(process.cwd(), 'src/app/(app)');
  const files = [
    ...sources(join(app, 'accounting/bank')),
    ...sources(join(app, 'payments/unassigned')),
  ];
  const names = files.map((file) => file.slice(app.length + 1).replaceAll('\\', '/'));
  expect(names).toEqual(
    expect.arrayContaining(['accounting/bank/page.tsx', 'payments/unassigned/actions.ts']),
  );
  expect(
    files.filter((file) => readFileSync(file, 'utf8').includes('window.location.reload')),
  ).toEqual([]);
});
