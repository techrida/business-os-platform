import { describe, expect, it } from 'vitest';

import { rollUp, type TbAccount, type TbSum } from './trial-balance.rules';

const accounts: TbAccount[] = [
  { id: 'a', code: '100', name: 'Cash', type: 'asset', parentId: null, isPostable: false },
  { id: 'b', code: '101', name: 'Bank', type: 'asset', parentId: 'a', isPostable: true },
  { id: 'c', code: '102', name: 'Petty cash', type: 'asset', parentId: 'a', isPostable: true },
  {
    id: 'd',
    code: '200',
    name: 'No activity',
    type: 'liability',
    parentId: null,
    isPostable: true,
  },
];
const sums: TbSum[] = [{ glAccountId: 'b', opening: '10.00', d: '5.00', c: '2.00' }];

describe('trial balance roll up', () => {
  it('includes nonzero accounts and ancestors, removes zero rows, and calculates closing debit minus credit', () => {
    const rows = rollUp(accounts, sums);
    expect(rows.map((row) => row.account.id)).toEqual(['a', 'b']);
    expect(rows[0]).toMatchObject({
      depth: 0,
      openingNpr: '10.00',
      debitNpr: '5.00',
      creditNpr: '2.00',
      closingNpr: '13.00',
    });
    expect(rows[1]).toMatchObject({ depth: 1, closingNpr: '13.00' });
  });
});
