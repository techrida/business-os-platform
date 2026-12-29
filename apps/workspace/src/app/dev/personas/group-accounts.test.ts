import { describe, expect, it } from 'vitest';

import { formatRoleLabel, groupPickerAccounts, type PickerAccount } from './group-accounts';

const acct = (
  partial: Partial<PickerAccount> & Pick<PickerAccount, 'id' | 'label' | 'login'>,
): PickerAccount => ({
  action: '/dev/api/accounts',
  ...partial,
});

describe('groupPickerAccounts', () => {
  it('places Founder in its own top section and separates department and portal groups', () => {
    const sections = groupPickerAccounts([
      acct({ id: '1', label: 'Mark Upton', login: 'sales@dev.bos.test', role: 'sales' }),
      acct({ id: '2', label: 'Bo Strapper', login: 'founder@dev.bos.test', role: 'founder' }),
      acct({ id: '3', label: 'Rich Moneyworth', login: 'finance@dev.bos.test', role: 'finance' }),
      acct({
        id: '4',
        label: 'Bea Buyer',
        login: 'customer@dev.bos.test',
        role: 'customer_user',
        portalKind: 'customer',
        action: 'https://portal.bos.test/dev/api/accounts',
      }),
      acct({
        id: '5',
        label: 'Selma Goods',
        login: 'vendor@dev.bos.test',
        role: 'vendor_user',
        portalKind: 'vendor',
        action: 'https://portal.bos.test/dev/api/accounts',
      }),
      acct({ id: '6', label: 'Brandy Buzz', login: 'marketing@dev.bos.test', role: 'marketing' }),
    ]);

    expect(sections.map((s) => s.id)).toEqual(['founder', 'operations', 'commercial', 'portals']);
    expect(sections[0]!.accounts.map((a) => a.label)).toEqual(['Bo Strapper']);
    expect(sections[1]!.accounts.map((a) => a.label)).toEqual(['Rich Moneyworth']);
    expect(sections[2]!.accounts.map((a) => a.label)).toEqual(['Brandy Buzz', 'Mark Upton']);
    expect(sections[3]!.accounts.map((a) => a.label)).toEqual(['Bea Buyer', 'Selma Goods']);
  });

  it('formats known and fallback role labels', () => {
    expect(formatRoleLabel({ role: 'founder' })).toBe('Founder');
    expect(formatRoleLabel({ role: 'operations_head' })).toBe('Operations head');
    expect(formatRoleLabel({ portalKind: 'customer' })).toBe('Customer');
    expect(formatRoleLabel({ portalKind: 'vendor' })).toBe('Vendor');
    expect(formatRoleLabel({})).toBe('Staff');
  });
});
