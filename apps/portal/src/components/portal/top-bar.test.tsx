import type { VendorPortalCapability } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { visiblePortalLinks } from '@/lib/nav/links';

import { TopBar } from './top-bar';

let pathname = '/';
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const USER_ID = '00000000-0000-4000-8000-000000000011';

describe('TopBar across customer and vendor portals', () => {
  it.each([
    ['/', 'Home'],
    ['/quotations/q-1', 'Quotations'],
    ['/projects/project-1', 'Projects'],
    ['/milestones/order-1', 'Projects'],
    ['/invoices/invoice-1', 'Billing'],
    ['/payments/new', 'Billing'],
  ])('keeps the customer navigation and active area at %s', (path, active) => {
    pathname = path;
    const html = renderToStaticMarkup(<TopBar />);
    expect(html).toContain('aria-label="Customer portal"');
    for (const label of ['Home', 'Quotations', 'Projects', 'Billing']) {
      expect(html).toContain(`>${label}</a>`);
    }
    for (const gone of ['Milestones', 'Invoices', 'Payments'])
      expect(html).not.toContain(`>${gone}</a>`);
    expect(html).toMatch(new RegExp(`aria-current="page"[^>]*>${active}</a>`));
    expect(html).not.toContain('aria-label="Vendor portal"');
    expect(html).not.toContain('href="/vendor');
    expect(html).not.toContain('href="/users"');
    expect(html).toMatch(/<form(?=[^>]*method="post")(?=[^>]*action="\/auth\/logout")/);
  });

  it('puts Users last when company administration is available', () => {
    pathname = '/users';
    const html = renderToStaticMarkup(
      <TopBar links={visiblePortalLinks({ isAdmin: true, can: () => false })} />,
    );
    const labels = [...html.matchAll(/>(Home|Quotations|Projects|Billing|Users)<\/a>/g)];
    expect(labels.map((match) => match[1])).toEqual([
      'Home',
      'Quotations',
      'Projects',
      'Billing',
      'Users',
    ]);
    expect(html).toMatch(/aria-current="page"[^>]*>Users<\/a>/);
  });

  it.each<{ capability: VendorPortalCapability; links: string[] }>([
    {
      capability: 'full',
      links: ['Home', 'RFQs', 'Purchase orders', 'Bills', 'Deliveries', 'Account'],
    },
    { capability: 'read_only', links: ['Home', 'Purchase orders', 'Bills', 'Account'] },
    { capability: 'onboarding_only', links: ['Home'] },
    { capability: 'none', links: [] },
  ])('keeps vendor navigation within $capability', ({ capability, links }) => {
    pathname = '/vendor/bills/bill-1';
    const html = renderToStaticMarkup(<TopBar kind="vendor" capability={capability} />);
    expect(html).toContain('Vendor portal');
    for (const label of ['Home', 'RFQs', 'Purchase orders', 'Bills', 'Deliveries', 'Account']) {
      expect(html.includes(`>${label}</a>`)).toBe(links.includes(label));
    }
    expect(html).not.toContain('aria-label="Customer portal"');
    for (const href of ['/', '/milestones', '/invoices', '/payments']) {
      expect(html).not.toContain(`href="${href}"`);
    }
    if (links.includes('Bills')) {
      expect(html).toMatch(/aria-current="page"[^>]*>Bills<\/a>/);
    }
    expect(html).toMatch(/<form(?=[^>]*method="post")(?=[^>]*action="\/auth\/logout")/);
  });

  it.each(['customer', 'vendor'] as const)(
    'shows the %s their own account button with picture and name, which opens the profile',
    (kind) => {
      pathname = kind === 'vendor' ? '/vendor' : '/';
      const html = renderToStaticMarkup(
        <TopBar
          kind={kind}
          account={{
            id: USER_ID,
            name: 'Penny Pincher',
            imageDocumentId: null,
            canSetPicture: true,
          }}
        />,
      );
      expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>/);
      expect(html).toContain('Your profile: </span>');
      expect(html).toContain('Penny Pincher');
      // Initials, not a picture, when there is none.
      expect(html).toContain('>PP<');
      // The account button sits before sign-out.
      expect(html.indexOf('Penny Pincher')).toBeLessThan(html.indexOf('action="/auth/logout"'));
    },
  );

  it('shows the name without a profile button when the own user id is unknown', () => {
    pathname = '/';
    const html = renderToStaticMarkup(
      <TopBar
        account={{ id: null, name: 'Penny Pincher', imageDocumentId: null, canSetPicture: false }}
      />,
    );
    expect(html).toContain('Penny Pincher');
    expect(html).not.toContain('aria-haspopup="dialog"');
  });

  it('shows no account at all when it could not be read', () => {
    pathname = '/';
    const html = renderToStaticMarkup(<TopBar />);
    expect(html).not.toContain('aria-haspopup="dialog"');
    expect(html).toMatch(/<form(?=[^>]*method="post")(?=[^>]*action="\/auth\/logout")/);
  });
});
