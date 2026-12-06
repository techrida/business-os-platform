// Chart of accounts contracts (P7 unit F04): the approval fact of a chart change and the payload union. The DB copy
// of the two enums is checked in apps/api (gl-accounts.rules.test.ts): this package does not depend on @bos/db.
// Run with: pnpm --filter @bos/contracts exec vitest run src/gl/accounts.test.ts
import { describe, expect, it } from 'vitest';

import { APPROVAL_FACTS } from '../approval-facts.js';
import { GL_CONFIG_CHANGE_KINDS, GlConfigChangePayloadSchema } from './accounts.js';

describe('gl_config_change approval facts', () => {
  it('lists the kind fact of gl_config_change with the six kinds', () => {
    const facts = APPROVAL_FACTS.gl_config_change;
    expect(facts?.map((f) => [f.key, f.kind])).toEqual([['kind', 'choice']]);
    expect(facts?.[0]?.options?.map((o) => o.value)).toEqual([...GL_CONFIG_CHANGE_KINDS]);
  });
});

describe('GlConfigChangePayloadSchema', () => {
  const account = '5d1f9a0e-3c2b-4f7a-9e1d-2b3c4d5e6f70';
  const created = {
    code: '1500',
    name: 'Fixed assets',
    type: 'asset',
    parentId: null,
    isPostable: false,
    isControl: false,
    currency: null,
    cashFlowTag: null,
    effectiveFrom: '2026-01-01',
  };

  it('parses each config change payload kind and refuses an unknown kind', () => {
    const payloads = [
      { kind: 'account_create', body: created },
      {
        kind: 'account_update',
        accountId: account,
        body: { expectedVersion: 1, account: { name: 'Fixed assets at cost' } },
      },
      {
        kind: 'account_retire',
        accountId: account,
        body: { expectedVersion: 2, effectiveTo: '2026-12-31' },
      },
      { kind: 'template_load', body: { template: 'default' } },
      {
        kind: 'roles_set',
        body: {
          roles: [{ roleKey: 'ar_control', glAccountId: account, effectiveFrom: '2026-01-01' }],
        },
      },
      {
        kind: 'links_set',
        body: {
          links: [
            {
              ownerType: 'expense_account',
              ownerId: account,
              purpose: 'expense',
              glAccountId: null,
            },
          ],
        },
      },
    ];
    expect(payloads.map((p) => p.kind)).toEqual([...GL_CONFIG_CHANGE_KINDS]);
    for (const payload of payloads) {
      expect(GlConfigChangePayloadSchema.parse(payload), payload.kind).toEqual(payload);
    }
    expect(GlConfigChangePayloadSchema.safeParse({ kind: 'x' }).success).toBe(false);
  });
});
