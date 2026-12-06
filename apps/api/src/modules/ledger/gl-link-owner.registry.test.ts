// Unit test of GlLinkOwnerRegistry (P7 unit F01): one source per owner type, listed in GL_LINK_OWNERS order.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/ledger/gl-link-owner.registry.test.ts
import { describe, expect, it } from 'vitest';

import { GlLinkOwnerRegistry, type GlLinkOwnerSource } from './gl-link-owner.registry';

const source = (ownerType: string): GlLinkOwnerSource => ({
  ownerType,
  listRows: () => Promise.resolve([]),
});

describe('GlLinkOwnerRegistry', () => {
  it('registers one source per owner type and refuses unknown, gl_account and repeated ones', () => {
    const registry = new GlLinkOwnerRegistry();
    registry.register(source('company_bank_account'));
    registry.register(source('expense_account'));
    expect(registry.sources().map((s) => s.ownerType)).toEqual([
      'expense_account',
      'company_bank_account',
    ]);
    expect(() => registry.register(source('nothing'))).toThrow('unknown link owner type "nothing"');
    expect(() => registry.register(source('gl_account'))).toThrow(
      'link owner type "gl_account" lists no rows',
    );
    expect(() => registry.register(source('expense_account'))).toThrow(
      'link owner type "expense_account" is already registered',
    );
  });
});
