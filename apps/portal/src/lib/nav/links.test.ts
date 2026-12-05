import { describe, expect, it } from 'vitest';

import { COMMERCIAL_PORTAL_LINKS } from './commercial';
import { CORE_PORTAL_LINKS } from './core';
import { PORTAL_LINKS, visiblePortalLinks } from './links';

const labels = (links: readonly { label: string }[]) => links.map((link) => link.label);

describe('portal links', () => {
  it('the core links keep the as-built labels, addresses and order', () => {
    expect(CORE_PORTAL_LINKS.map(({ label, href, owns }) => [label, href, owns])).toEqual([
      ['Quotations', '/', ['/', '/quotations']],
      ['Projects', '/projects', ['/projects']],
      ['Milestones', '/milestones', ['/milestones']],
      ['Invoices', '/invoices', ['/invoices']],
      ['Payments', '/payments', ['/payments']],
      ['Users', '/users', ['/users']],
    ]);
  });

  it('Users is shown only to the customer admin', () => {
    const customer = ['Quotations', 'Projects', 'Milestones', 'Invoices', 'Payments'];
    expect(labels(visiblePortalLinks({ isAdmin: false, can: () => false }))).toEqual(customer);
    expect(labels(visiblePortalLinks({ isAdmin: true, can: () => false }))).toEqual([
      ...customer,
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
