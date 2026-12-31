import { describe, expect, it } from 'vitest';

import { COMMERCIAL_PORTAL_LINKS } from './commercial';
import { CORE_PORTAL_LINKS } from './core';
import { PORTAL_LINKS, visiblePortalLinks } from './links';

const labels = (links: readonly { label: string }[]) => links.map((link) => link.label);

describe('portal links', () => {
  it('the core links are Home, Quotations, Projects, Billing, KYB and Users', () => {
    expect(CORE_PORTAL_LINKS.map(({ label, href, owns }) => [label, href, owns])).toEqual([
      ['Home', '/', ['/']],
      ['Quotations', '/quotations', ['/quotations']],
      ['Projects', '/projects', ['/projects', '/milestones']],
      ['Billing', '/invoices', ['/invoices', '/payments', '/statement']],
      ['KYB', '/kyb', ['/kyb']],
      ['Users', '/users', ['/users']],
    ]);
  });

  it('every link has a sidebar icon', () => {
    for (const link of PORTAL_LINKS) expect(link.icon).toBeTruthy();
  });

  it('KYB and Users are shown only to the customer admin', () => {
    const customer = ['Home', 'Quotations', 'Projects', 'Billing'];
    expect(labels(visiblePortalLinks({ isAdmin: false, can: () => false }))).toEqual(customer);
    expect(labels(visiblePortalLinks({ isAdmin: true, can: () => false }))).toEqual([
      ...customer,
      'KYB',
      'Users',
    ]);
  });

  it('ids are unique and start with their lane name', () => {
    for (const { id } of CORE_PORTAL_LINKS) expect(id).toMatch(/^core\./);
    for (const { id } of COMMERCIAL_PORTAL_LINKS) expect(id).toMatch(/^commercial\./);
    const ids = PORTAL_LINKS.map((link) => link.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
