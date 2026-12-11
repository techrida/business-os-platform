import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ReceivablesStatementsPage from './page';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getMe: vi.fn(),
  listCustomers: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
// The live grants come from GET /v1/me; when it fails the page falls back to the role defaults.
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMe: mocks.getMe,
}));
vi.mock('@/components/p2/customers/api', () => ({ listCustomers: mocks.listCustomers }));
// The form is a client component; statement-form.test.tsx covers it.
vi.mock('./_components/statement-form', () => ({ StatementForm: () => null }));

const CUSTOMER = '11111111-1111-4111-8111-111111111111';

async function render(params: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(
    await ReceivablesStatementsPage({ searchParams: Promise.resolve(params) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['founder'] });
  mocks.getMe.mockRejectedValue(new Error('down'));
  mocks.listCustomers.mockResolvedValue({
    items: [{ id: CUSTOMER, legalName: 'Himalayan Traders Pvt. Ltd.' }],
  });
});

describe('receivables statements', () => {
  it('draws the Statements tab of the Receivables hub', async () => {
    const html = await render();
    expect(html).toContain('href="/receivables/statements"');
    expect(html).toMatch(/aria-current="page"[^>]*>Statements<\/a>/);
    expect(html).toContain('Download a customer&#x27;s statement of account');
  });

  it('tells a person without ar.read and calls nothing', async () => {
    mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['sales'] });
    const html = await render();
    expect(html).toContain('Your roles do not include receivables');
    expect(mocks.listCustomers).not.toHaveBeenCalled();
  });
});
