import { describe, expect, it } from 'vitest';

import { COMMERCIAL_PORTAL_LINKS } from './commercial';

describe('Commercial portal links (C00)', () => {
  it('declares the Contracts portal link, ready since C17', () => {
    expect(COMMERCIAL_PORTAL_LINKS).toMatchObject([
      { id: 'commercial.contracts', permission: 'portal.contract.read', ready: true },
    ]);
  });
});
