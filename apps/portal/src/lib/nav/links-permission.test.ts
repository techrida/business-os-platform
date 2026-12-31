import { describe, expect, it, vi } from 'vitest';

import { visiblePortalLinks } from './links';

vi.mock('./commercial', () => ({
  COMMERCIAL_PORTAL_LINKS: [
    {
      id: 'commercial.a',
      label: 'A',
      href: '/a',
      icon: 'home',
      owns: ['/a'],
      order: 60,
      ready: false,
    },
    {
      id: 'commercial.b',
      label: 'B',
      href: '/b',
      icon: 'home',
      owns: ['/b'],
      order: 15,
      ready: true,
      permission: 'portal.b',
    },
  ],
}));

const ids = (links: readonly { id: string }[]) => links.map((link) => link.id);

describe('portal links with a permission', () => {
  it('a link that is not ready, or needs a permission the person lacks, is hidden', () => {
    const none = ids(visiblePortalLinks({ isAdmin: true, can: () => false }));
    expect(none).not.toContain('commercial.a');
    expect(none).not.toContain('commercial.b');
    const withB = ids(visiblePortalLinks({ isAdmin: false, can: (p) => p === 'portal.b' }));
    // commercial.b (order 15) comes third, after Home and Quotations.
    expect(withB.slice(0, 3)).toEqual(['core.home', 'core.quotations', 'commercial.b']);
    expect(withB).not.toContain('commercial.a');
  });
});
