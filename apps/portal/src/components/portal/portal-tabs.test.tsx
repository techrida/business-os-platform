import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { accountTabs } from '@/components/vendor/account-tabs';

import { BILLING_TABS } from './billing-tabs';
import { PortalTabs } from './portal-tabs';
import { PROJECT_TABS } from './project-tabs';

let pathname = '/payments/new';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));

describe('PortalTabs', () => {
  it('Billing tabs mark the current tab', () => {
    pathname = '/payments/new';
    const html = renderToStaticMarkup(<PortalTabs label="Billing" tabs={BILLING_TABS} />);
    expect(html).toContain('aria-label="Billing"');
    expect(html).toContain('>Invoices</a>');
    expect(html).toMatch(/aria-current="page"[^>]*>Payments<\/a>/);
    expect(html.match(/aria-current/g)).toHaveLength(1);
    expect(accountTabs('read_only').map((t) => t.label)).toEqual(['Company papers']);
    expect(accountTabs('full').map((t) => t.label)).toEqual(['Company papers', 'Bank account']);
  });

  it('Projects tabs reach the milestones page and mark it current there', () => {
    pathname = '/milestones/order-1';
    const html = renderToStaticMarkup(<PortalTabs label="Projects" tabs={PROJECT_TABS} />);
    expect(html).toContain('href="/projects"');
    expect(html).toContain('href="/milestones"');
    expect(html).toMatch(/aria-current="page"[^>]*>Milestones<\/a>/);
    expect(html.match(/aria-current/g)).toHaveLength(1);
  });
});
