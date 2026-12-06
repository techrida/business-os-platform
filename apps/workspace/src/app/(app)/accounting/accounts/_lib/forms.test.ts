// The chart of accounts forms (P7 unit F04, tests W2 and W3): what each form sends, and what it refuses.
import { describe, expect, it } from 'vitest';

import { parseCreateAccount, parseLinks, parseRoles } from './forms';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';
const BANK = '33333333-3333-4333-8333-333333333333';

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return form;
}

const account = {
  code: '1110',
  name: 'Cash in hand',
  type: 'asset',
  parentId: '',
  isPostable: 'on',
  currency: '',
  cashFlowTag: '',
  effectiveFrom: '2026-07-17',
};

describe('chart of accounts forms', () => {
  it('parses the account form and refuses a control account that is not postable', () => {
    expect(parseCreateAccount(formOf(account))).toEqual({
      ok: true,
      data: {
        code: '1110',
        name: 'Cash in hand',
        type: 'asset',
        parentId: null,
        isPostable: true,
        isControl: false,
        currency: null,
        cashFlowTag: null,
        effectiveFrom: '2026-07-17',
      },
    });

    const { isPostable: _postable, ...heading } = account;
    const refused = parseCreateAccount(formOf({ ...heading, isControl: 'on' }));
    expect(refused).toEqual({
      ok: false,
      errors: { isControl: 'A control account must be postable.' },
    });

    expect(parseCreateAccount(formOf({ ...account, code: '', effectiveFrom: '' }))).toEqual({
      ok: false,
      errors: {
        code: 'Enter a code of up to 20 characters.',
        effectiveFrom: 'Choose the date the account starts.',
      },
    });
  });

  it('sends only changed roles and links, with empty meaning remove', () => {
    const roles = parseRoles(
      formOf({
        'role.ar_control': ACCOUNT_B,
        'current.ar_control': ACCOUNT_A,
        'role.ap_control': ACCOUNT_A,
        'current.ap_control': ACCOUNT_A,
        rolesFrom: '2026-07-17',
      }),
    );
    expect(roles).toEqual({
      ok: true,
      data: {
        roles: [{ roleKey: 'ar_control', glAccountId: ACCOUNT_B, effectiveFrom: '2026-07-17' }],
      },
    });

    const links = parseLinks(
      formOf({
        [`link.company_bank_account.${BANK}.bank`]: '',
        [`currentLink.company_bank_account.${BANK}.bank`]: ACCOUNT_A,
        [`link.expense_account.${ACCOUNT_B}.expense`]: ACCOUNT_A,
        [`currentLink.expense_account.${ACCOUNT_B}.expense`]: ACCOUNT_A,
      }),
    );
    expect(links).toEqual({
      ok: true,
      data: {
        links: [
          { ownerType: 'company_bank_account', ownerId: BANK, purpose: 'bank', glAccountId: null },
        ],
      },
    });

    expect(
      parseRoles(
        formOf({ 'role.ar_control': ACCOUNT_A, 'current.ar_control': ACCOUNT_A, rolesFrom: '' }),
      ),
    ).toEqual({ ok: false, errors: { rolesFrom: 'Choose at least one new account.' } });
  });
});
