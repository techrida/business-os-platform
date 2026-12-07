import { expect, it } from 'vitest';
import { parseCreateAccount, parseLinks, parseRoles } from './forms';
const id = '12345678-1234-4234-8234-123456789abc';
const other = '12345678-1234-4234-8234-123456789abd';
function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}
it('parses the account form and refuses a control account that is not postable', () => {
  const data = form({ code: '1000', name: 'Cash', type: 'asset', effectiveFrom: '2026-01-01' });
  expect(parseCreateAccount(data)).toMatchObject({
    ok: true,
    data: { parentId: null, currency: null },
  });
  data.set('isControl', 'on');
  expect(parseCreateAccount(data)).toMatchObject({
    ok: false,
    errors: { isControl: 'A control account must be postable.' },
  });
});
it('sends only changed roles and links, with empty meaning remove', () => {
  expect(
    parseRoles(
      form({
        'role.ar_control': id,
        'current.ar_control': id,
        'role.ap_control': other,
        'current.ap_control': id,
        rolesFrom: '2026-01-01',
      }),
    ),
  ).toEqual({
    ok: true,
    data: { roles: [{ roleKey: 'ap_control', glAccountId: other, effectiveFrom: '2026-01-01' }] },
  });
  expect(
    parseLinks(
      form({
        [`link.expense_account.${id}.expense`]: '',
        [`currentLink.expense_account.${id}.expense`]: other,
        [`link.expense_account.${other}.expense`]: id,
        [`currentLink.expense_account.${other}.expense`]: id,
      }),
    ),
  ).toEqual({
    ok: true,
    data: {
      links: [{ ownerType: 'expense_account', ownerId: id, purpose: 'expense', glAccountId: null }],
    },
  });
});
