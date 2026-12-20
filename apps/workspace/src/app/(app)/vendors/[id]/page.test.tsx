// @vitest-environment jsdom
import { DEFAULT_ROLE_PERMISSIONS } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['procurement'] as string[] }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  // The live grants are each role's built-in ones.
  getMe: () =>
    Promise.resolve({
      permissions: session.roles.flatMap((role) =>
        Object.entries(
          (DEFAULT_ROLE_PERMISSIONS as Record<string, Record<string, string> | undefined>)[role] ??
            {},
        ).map(([permission, scope]) => ({ permission, scope })),
      ),
    }),
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: session.roles, accessToken: 'tok' }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/vendors',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../actions', () => ({
  addContactAction: vi.fn(),
  decideBankAction: vi.fn(),
  grantPortalAction: vi.fn(),
  lifecycleAction: vi.fn(),
  makePrimaryContactAction: vi.fn(),
  proposeBankAction: vi.fn(),
}));
const api = vi.hoisted(() => ({
  getVendor: vi.fn(),
  listVendorContacts: vi.fn(),
  listVendorAccounts: vi.fn(),
  listBankAccounts: vi.fn(),
  getVendorReviewReadiness: vi.fn(),
}));
vi.mock('@/lib/api-vendors', () => api);
const partiesApi = vi.hoisted(() => ({ getPartyReadiness: vi.fn() }));
vi.mock('@/lib/api-parties', () => partiesApi);
vi.mock('@/components/p2/customers/api', () => ({
  listVerificationCases: () => Promise.resolve({ items: [], total: null }),
}));
// The logo editor talks to the upload API on mount; it is not what these tests look at.
vi.mock('../../customers/_components/company-logo-upload', () => ({
  CompanyLogoUpload: () => null,
}));

const { default: VendorPage } = await import('./page');

const ID = '11111111-1111-4111-8111-111111111111';
const uuid = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;

const vendor = (over: Record<string, unknown> = {}) => ({
  id: ID,
  legalName: 'Himal Traders Pvt. Ltd.',
  tradeName: null,
  website: null,
  kind: 'company',
  pan: '301234567',
  vatRegistered: true,
  country: 'NP',
  address: null,
  status: 'approved',
  version: 1,
  approvedAt: null,
  ...over,
});
const bank = (n: number, over: Record<string, unknown> = {}) => ({
  id: uuid(n),
  vendorPartyId: ID,
  bankName: `Bank ${n}`,
  branch: null,
  accountName: 'Himal Traders',
  accountLast4: String(1000 + n),
  status: 'active',
  proposedVia: 'staff',
  verifiedAt: '2026-11-08T05:45:00.000Z',
  ...over,
});
const contact = (n: number) => ({
  id: uuid(100 + n),
  vendorPartyId: ID,
  name: `Contact ${n}`,
  email: null,
  emails: [],
  country: 'NP',
  phones: [],
  role: null,
  isPrimary: n === 1,
  version: 1,
});

async function page() {
  return VendorPage({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) });
}
async function render(): Promise<Document> {
  return new DOMParser().parseFromString(renderToStaticMarkup(await page()), 'text/html');
}
function card(doc: Document, title: string): Element | null {
  const heading = [...doc.querySelectorAll('h2')].find((h) => h.textContent?.trim() === title);
  return heading?.closest('section, aside') ?? null;
}
const buttons = (root: ParentNode, label: string) =>
  [...root.querySelectorAll('button')].filter((b) => b.textContent?.trim() === label);

beforeEach(() => {
  session.roles = ['procurement'];
  api.getVendor.mockResolvedValue(vendor());
  api.listVendorContacts.mockResolvedValue([]);
  api.listVendorAccounts.mockResolvedValue([]);
  api.listBankAccounts.mockResolvedValue([]);
  api.getVendorReviewReadiness.mockResolvedValue({ kybSubmitted: false });
  partiesApi.getPartyReadiness.mockResolvedValue([]);
});

describe('vendor detail: pending bank decisions at the top right', () => {
  it('puts a proposed account and its Verify decision first in the page body, once', async () => {
    session.roles = ['finance'];
    api.listBankAccounts.mockResolvedValue([
      bank(1, { status: 'proposed', verifiedAt: null }),
      bank(2),
    ]);
    const doc = await render();
    const pending = card(doc, 'Bank accounts to verify');
    expect(pending).not.toBeNull();
    expect(pending!.textContent).toContain('Bank 1');
    expect(pending!.textContent).not.toContain('Bank 2');
    expect(buttons(pending!, 'Verify account')).toHaveLength(1);
    // The decision is offered once, not again under the bank list.
    expect(buttons(doc, 'Verify account')).toHaveLength(1);
    expect(buttons(card(doc, 'Bank accounts')!, 'Verify account')).toHaveLength(0);
    // Before the long lists and before the profile card.
    for (const later of ['Contacts', 'Terms by legal entity', 'Bank accounts', 'Profile']) {
      const node = card(doc, later)!;
      expect(
        pending!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('shows no pending card to someone who cannot verify, or with nothing proposed', async () => {
    api.listBankAccounts.mockResolvedValue([bank(1, { status: 'proposed', verifiedAt: null })]);
    expect(card(await render(), 'Bank accounts to verify')).toBeNull();
    session.roles = ['finance'];
    api.listBankAccounts.mockResolvedValue([bank(1)]);
    expect(card(await render(), 'Bank accounts to verify')).toBeNull();
  });

  it('does not offer Verify on an account the viewer proposed, and says another person verifies it', async () => {
    session.roles = ['finance'];
    const mine = { verify: false, verifyBlockedBySod: true, withdraw: false };
    const theirs = { verify: true, verifyBlockedBySod: false, withdraw: false };
    api.listBankAccounts.mockResolvedValue([
      bank(1, { status: 'proposed', verifiedAt: null, can: mine }),
      bank(2, { status: 'proposed', verifiedAt: null, can: theirs }),
    ]);
    let doc = await render();
    const pending = card(doc, 'Bank accounts to verify');
    expect(pending!.textContent).toContain('Bank 2');
    expect(pending!.textContent).not.toContain('Bank 1');
    expect(buttons(doc, 'Verify account')).toHaveLength(1);

    api.listBankAccounts.mockResolvedValue([
      bank(1, { status: 'proposed', verifiedAt: null, can: mine }),
    ]);
    doc = await render();
    expect(card(doc, 'Bank accounts to verify')).toBeNull();
    expect(buttons(doc, 'Verify account')).toHaveLength(0);
    expect(card(doc, 'Bank accounts')!.textContent).toContain(
      'You proposed this account, so another person must verify it.',
    );
  });

  it('without per-account capabilities (an older API) keeps offering Verify by the role grant', async () => {
    session.roles = ['finance'];
    api.listBankAccounts.mockResolvedValue([bank(1, { status: 'proposed', verifiedAt: null })]);
    const doc = await render();
    expect(buttons(card(doc, 'Bank accounts to verify')!, 'Verify account')).toHaveLength(1);
    expect(doc.body.textContent).not.toContain('You proposed this account');
  });
});

describe('vendor detail: long lists are capped with View all', () => {
  let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  });
  afterEach(async () => {
    await mounted?.unmount();
    mounted = undefined;
    document.body.innerHTML = '';
  });

  it('shows three contacts and three bank accounts in place, and every one in the View all dialog', async () => {
    api.listVendorContacts.mockResolvedValue([1, 2, 3, 4, 5].map(contact));
    api.listBankAccounts.mockResolvedValue([1, 2, 3, 4, 5].map((n) => bank(n)));
    mounted = await mountForm(await page());

    const contacts = [...document.querySelectorAll('h2')]
      .find((h) => h.textContent?.trim() === 'Contacts')!
      .closest('section')!;
    expect(contacts.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(contacts.textContent).not.toContain('Contact 4');
    await click(buttons(contacts, 'View all (5)')[0]!);
    let dialog = document.querySelector('[role="dialog"]')!;
    for (const n of [1, 2, 3, 4, 5]) expect(dialog.textContent).toContain(`Contact ${n}`);
    await click(buttons(dialog, 'Close').at(-1)!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    const banks = [...document.querySelectorAll('h2')]
      .find((h) => h.textContent?.trim() === 'Bank accounts')!
      .closest('section')!;
    expect(banks.textContent).toContain('Bank 3');
    expect(banks.textContent).not.toContain('Bank 4');
    await click(buttons(banks, 'View all (5)')[0]!);
    dialog = document.querySelector('[role="dialog"]')!;
    for (const n of [1, 2, 3, 4, 5]) expect(dialog.textContent).toContain(`Bank ${n}`);
  });

  it('offers no View all while a list fits', async () => {
    api.listVendorContacts.mockResolvedValue([1, 2, 3].map(contact));
    api.listBankAccounts.mockResolvedValue([1, 2, 3].map((n) => bank(n)));
    const doc = await render();
    expect(doc.body.textContent).not.toContain('View all');
    expect(card(doc, 'Contacts')!.querySelectorAll('tbody tr')).toHaveLength(3);
  });
});

describe('vendor detail: the primary contact', () => {
  it('shows the website and the link to the shared organization profile', async () => {
    api.getVendor.mockResolvedValue(vendor({ website: 'https://himal.example/' }));
    const doc = await render();
    const link = [...doc.querySelectorAll('a')].find(
      (a) => a.getAttribute('href') === 'https://himal.example/',
    );
    expect(link?.textContent).toContain('https://himal.example/');
    expect(doc.body.innerHTML).toContain(`href="/parties/${ID}"`);
  });

  it('shows the action-blocked readiness warning with the missing details only once', async () => {
    partiesApi.getPartyReadiness.mockResolvedValue([
      {
        partyId: ID,
        action: 'approve_verification',
        ready: false,
        issues: [{ field: 'address', message: 'Add the party address before verification' }],
      },
      {
        partyId: ID,
        action: 'submit_verification',
        ready: false,
        issues: [{ field: 'address', message: 'Add the party address before verification' }],
      },
    ]);
    const doc = await render();
    expect(doc.body.textContent).toContain(
      'Some actions are blocked until this profile is complete',
    );
    expect(doc.body.textContent?.match(/Add the party address before verification/g)).toHaveLength(
      1,
    );
  });

  it('marks the primary contact and offers Make primary on the others to a writer', async () => {
    api.listVendorContacts.mockResolvedValue([1, 2].map(contact));
    const doc = await render();
    const rows = [...card(doc, 'Contacts')!.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Primary contact');
    expect(rows[1]!.textContent).not.toContain('Primary contact');
    expect(buttons(rows[0]!, 'Make primary')).toHaveLength(0);
    expect(buttons(rows[1]!, 'Make primary')).toHaveLength(1);
    expect(doc.body.textContent).not.toContain('Main contact');

    session.roles = ['finance'];
    const readerDoc = await render();
    expect(readerDoc.body.textContent).toContain('Primary contact');
    expect(buttons(readerDoc, 'Make primary')).toHaveLength(0);
  });
});
