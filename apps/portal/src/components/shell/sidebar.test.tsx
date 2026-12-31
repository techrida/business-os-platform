import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { visibleVendorLinks } from '@/components/vendor/vendor-nav';
import { visiblePortalLinks } from '@/lib/nav/links';

import type { SidebarLink } from './nav-link';
import { PortalSidebar } from './sidebar';
import { ShellFrame } from './shell-state';

const nav = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const USER_ID = '00000000-0000-4000-8000-000000000011';

const customerLinks = visiblePortalLinks({ isAdmin: false, can: () => false });

function renderSidebar(
  kind: 'customer' | 'vendor' = 'customer',
  links: readonly SidebarLink[] = customerLinks,
) {
  return renderToStaticMarkup(
    <ShellFrame>
      <PortalSidebar
        kind={kind}
        links={links}
        account={{
          id: USER_ID,
          name: 'Penny Pincher',
          imageDocumentId: null,
          canSetPicture: true,
        }}
      />
    </ShellFrame>,
  );
}

describe('PortalSidebar', () => {
  it.each([
    ['/', 'Home'],
    ['/quotations/q-1', 'Quotations'],
    ['/projects/project-1', 'Projects'],
    ['/milestones/order-1', 'Projects'],
    ['/invoices/invoice-1', 'Billing'],
    ['/payments/new', 'Billing'],
  ])('keeps the customer navigation and active area at %s', (path, active) => {
    nav.pathname = path;
    const html = renderSidebar();
    expect(html).toContain('aria-label="Customer portal"');
    for (const label of ['Home', 'Quotations', 'Projects', 'Billing']) {
      expect(html).toContain(`>${label}</span>`);
    }
    for (const gone of ['Milestones', 'Invoices', 'Payments']) {
      expect(html).not.toContain(`>${gone}</span>`);
    }
    expect(html).toMatch(new RegExp(`aria-current="page"[^>]*>[\\s\\S]*?${active}</span>`));
    expect(html).not.toContain('aria-label="Vendor portal"');
    expect(html).not.toContain('href="/vendor');
    expect(html).not.toContain('href="/users"');
    expect(html).toMatch(
      /<form(?=[^>]*noValidate)(?=[^>]*method="post")(?=[^>]*action="\/auth\/logout")/,
    );
  });

  it('puts Users last when company administration is available', () => {
    nav.pathname = '/users';
    const html = renderSidebar('customer', visiblePortalLinks({ isAdmin: true, can: () => false }));
    const labels = [...html.matchAll(/>([^<>]+)<\/span>/g)].map((match) => match[1]);
    expect(labels).toContain('Users');
    const userIndex = labels.indexOf('Users');
    expect(userIndex).toBeGreaterThan(labels.indexOf('Billing'));
    expect(html).toMatch(/aria-current="page"[^>]*>[\s\S]*?Users<\/span>/);
  });

  it('renders each link with its icon and accessible label', () => {
    nav.pathname = '/';
    const html = renderSidebar();
    for (const label of ['Home', 'Quotations', 'Projects', 'Billing']) {
      expect(html).toMatch(
        new RegExp(`<svg[^>]*aria-hidden="true"[\\s\\S]*?</svg>[\\s\\S]*?>${label}</span>`),
      );
    }
  });

  it('shows the signed-in person account button and the sign-out form in the sidebar footer', () => {
    nav.pathname = '/';
    const html = renderSidebar();
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>/);
    expect(html).toContain('Your profile: </span>');
    expect(html).toContain('Penny Pincher');
    expect(html.indexOf('Penny Pincher')).toBeLessThan(html.indexOf('action="/auth/logout"'));
  });

  it('leaves the AGPL-3.0 source link out of the sidebar', () => {
    nav.pathname = '/';
    const html = renderSidebar();
    expect(html).not.toContain('Source code (AGPL-3.0)');
  });

  it.each<{ capability: 'full' | 'read_only' | 'onboarding_only' | 'none'; links: string[] }>([
    {
      capability: 'full',
      links: ['Home', 'RFQs', 'Purchase orders', 'Bills', 'Deliveries', 'Account'],
    },
    { capability: 'read_only', links: ['Home', 'Purchase orders', 'Bills', 'Account'] },
    { capability: 'onboarding_only', links: ['Home'] },
    { capability: 'none', links: [] },
  ])('keeps vendor navigation within $capability', ({ capability, links }) => {
    nav.pathname = '/vendor/bills/bill-1';
    const html = renderSidebar('vendor', visibleVendorLinks(capability));
    expect(html).toContain('aria-label="Vendor portal"');
    for (const label of ['Home', 'RFQs', 'Purchase orders', 'Bills', 'Deliveries', 'Account']) {
      expect(html).toContain(`aria-label="Vendor portal"`);
      expect(html.includes(`>${label}</span>`)).toBe(links.includes(label));
    }
    expect(html).not.toContain('aria-label="Customer portal"');
    for (const href of ['/', '/milestones', '/invoices', '/payments']) {
      expect(html).not.toContain(`href="${href}"`);
    }
    if (links.includes('Bills')) {
      expect(html).toMatch(/aria-current="page"[^>]*>[\s\S]*?Bills<\/span>/);
    }
  });

  it('highlights vendor Home only on the exact /vendor path', () => {
    nav.pathname = '/vendor/bills';
    const html = renderSidebar('vendor', visibleVendorLinks('full'));
    expect(html).not.toMatch(/aria-current="page"[^>]*>[\s\S]*?Home<\/span>/);
    expect(html).toMatch(/aria-current="page"[^>]*>[\s\S]*?Bills<\/span>/);
  });

  it('highlights Account on the bank-account and onboarding pages', () => {
    for (const path of ['/vendor/account', '/vendor/bank-account', '/vendor/onboarding/upload']) {
      nav.pathname = path;
      const html = renderSidebar('vendor', visibleVendorLinks('read_only'));
      expect(html).toMatch(/aria-current="page"[^>]*>[\s\S]*?Account<\/span>/);
    }
  });
});
