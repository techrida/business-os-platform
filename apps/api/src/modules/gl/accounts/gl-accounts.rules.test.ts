// Pure helpers and the default chart of the chart of accounts (P7 unit F04).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/accounts/gl-accounts.rules.test.ts
import {
  GL_ACCOUNT_ROLES,
  GL_CONFIG_CHANGE_KINDS,
  GL_CONFIG_CHANGE_STATUSES,
  type GlAccountType,
  type GlConfigChangePayload,
} from '@bos/contracts';
import {
  GL_CONFIG_CHANGE_KINDS as DB_GL_CONFIG_CHANGE_KINDS,
  GL_CONFIG_CHANGE_STATUSES as DB_GL_CONFIG_CHANGE_STATUSES,
} from '@bos/db';
import { describe, expect, it } from 'vitest';

import { GL_CONFIG_CHANGE_WORKFLOW_SPEC as SEED_GL_CONFIG_CHANGE_WORKFLOW_SPEC } from '../../../../../../tools/seed-zitadel/src/workflow-specs';
import { DEFAULT_CHART } from './default-chart';
import {
  GL_CONFIG_CHANGE_WORKFLOW_SPEC,
  balanceOf,
  configChangeSummary,
  depthOf,
  normalSideOf,
} from './gl-accounts.rules';

const ACCOUNT = '5d1f9a0e-3c2b-4f7a-9e1d-2b3c4d5e6f70';

describe('chart rules', () => {
  it.each<[GlAccountType, 'debit' | 'credit']>([
    ['asset', 'debit'],
    ['liability', 'credit'],
    ['equity', 'credit'],
    ['income', 'credit'],
    ['expense', 'debit'],
  ])('derives normal side, depth, balance and summaries (%s is %s-normal)', (type, side) => {
    expect(normalSideOf(type)).toBe(side);
    const parents = new Map<string, string | null>([
      ['root', null],
      ['mid', 'root'],
      ['leaf', 'mid'],
    ]);
    expect(depthOf('root', parents)).toBe(0);
    expect(depthOf('leaf', parents)).toBe(2);
    expect(() =>
      depthOf(
        'a',
        new Map([
          ['a', 'b'],
          ['b', 'a'],
        ]),
      ),
    ).toThrow('Account hierarchy contains a cycle');
    expect(balanceOf('liability', '10.00', '25.50')).toBe('15.50');
    expect(balanceOf('asset', '10.00', '25.50')).toBe('-15.50');
    expect(balanceOf('expense', '0.1', '0.2')).toBe('-0.10');

    const summaries: [GlConfigChangePayload, string][] = [
      [
        {
          kind: 'account_create',
          body: {
            code: '1500',
            name: 'Fixed assets',
            type: 'asset',
            parentId: null,
            isPostable: false,
            isControl: false,
            currency: null,
            cashFlowTag: null,
            effectiveFrom: '2026-01-01',
          },
        },
        'Add account 1500 Fixed assets',
      ],
      [
        {
          kind: 'account_update',
          accountId: ACCOUNT,
          body: {
            expectedVersion: 1,
            account: { cashFlowTag: null, name: 'Cash', isControl: true },
          },
        },
        'Change account 5d1f9a0e (name, control, cash flow)',
      ],
      [
        {
          kind: 'account_retire',
          accountId: ACCOUNT,
          body: { expectedVersion: 1, effectiveTo: '2026-12-31' },
        },
        'Retire account 5d1f9a0e from 2026-12-31',
      ],
      [
        { kind: 'template_load', body: { template: 'default' } },
        'Load the default chart of accounts',
      ],
      [
        {
          kind: 'roles_set',
          body: {
            roles: [{ roleKey: 'ar_control', glAccountId: ACCOUNT, effectiveFrom: '2026-01-01' }],
          },
        },
        'Set 1 account role',
      ],
      [
        {
          kind: 'links_set',
          body: {
            links: [
              {
                ownerType: 'expense_account',
                ownerId: ACCOUNT,
                purpose: 'expense',
                glAccountId: null,
              },
              {
                ownerType: 'company_bank_account',
                ownerId: ACCOUNT,
                purpose: 'bank',
                glAccountId: ACCOUNT,
              },
            ],
          },
        },
        'Set 2 account links',
      ],
    ];
    for (const [payload, summary] of summaries) expect(configChangeSummary(payload)).toBe(summary);
    const long = configChangeSummary({
      kind: 'account_create',
      body: { ...(summaries[0]![0] as { body: object }).body, name: 'x'.repeat(160) } as never,
    });
    expect(long).toHaveLength(160);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('default chart', () => {
  it('the default chart covers every required role once and every parent code exists', () => {
    const byCode = new Map(DEFAULT_CHART.map((row) => [row.code, row]));
    expect(byCode.size).toBe(DEFAULT_CHART.length);
    for (const def of GL_ACCOUNT_ROLES.filter((r) => r.required)) {
      expect(
        DEFAULT_CHART.filter((row) => row.role === def.key),
        def.key,
      ).toHaveLength(1);
    }
    for (const row of DEFAULT_CHART) {
      if (row.role !== null) {
        expect(row.type, row.code).toBe(
          GL_ACCOUNT_ROLES.find((r) => r.key === row.role)?.accountType,
        );
        expect(row.isPostable, row.code).toBe(true);
      }
      if (row.parentCode !== null) {
        const parent = byCode.get(row.parentCode);
        expect(parent?.isPostable, row.code).toBe(false);
        expect(parent?.parentCode, row.code).toBeNull();
        expect(parent?.type, row.code).toBe(row.type);
      }
      if (row.isControl) expect(row.isPostable, row.code).toBe(true);
    }
  });
});

describe('chart change workflow', () => {
  it('the config change spec equals the seed copy', () => {
    expect(GL_CONFIG_CHANGE_WORKFLOW_SPEC).toStrictEqual(SEED_GL_CONFIG_CHANGE_WORKFLOW_SPEC);
  });
});

describe('enum copies', () => {
  it('the DB enum copies equal the contract enums', () => {
    expect(DB_GL_CONFIG_CHANGE_KINDS).toEqual(GL_CONFIG_CHANGE_KINDS);
    expect(DB_GL_CONFIG_CHANGE_STATUSES).toEqual(GL_CONFIG_CHANGE_STATUSES);
  });
});
