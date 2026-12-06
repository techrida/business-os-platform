import { describe, expect, it } from 'vitest';

import { COMMERCIAL_PORTAL_LINKS } from './commercial';

describe('Commercial portal links (C00)', () => {
  it('declares the Contracts portal link, hidden until C17', () => {
    expect(COMMERCIAL_PORTAL_LINKS).toEqual([
      {
        id: 'commercial.contracts',
        label: 'Contracts',
        href: '/contracts',
        owns: ['/contracts'],
        order: 60,
        ready: false,
        permission: 'portal.contract.read',
      },
    ]);
  });
});
