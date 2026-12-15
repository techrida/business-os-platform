// Unit tests of the posting event contract (P7 unit F01): the v2 event schema, the registry merged from the three
// lane files, the account roles and link owners, the books value lists and the root barrel.
// Run with: pnpm --filter @bos/contracts test
import { describe, expect, it } from 'vitest';

import * as root from '../index.js';
import { PostingEventV2Schema } from './event.js';
import { FINANCE_POSTING_EVENTS } from './events-finance.js';
import { PEOPLE_POSTING_EVENTS } from './events-people.js';
import { SUPPLY_POSTING_EVENTS } from './events-supply.js';
import {
  AS_BUILT_POSTING_EVENT_TYPES,
  POSTING_EVENT_TYPES,
  type PostingEventType,
  postingEventType,
} from './registry.js';
import { GL_ACCOUNT_ROLE_KEYS, GL_ACCOUNT_ROLES } from './account-roles.js';
import {
  ADVISER_SIGNOFF_AREAS,
  AdviserSignoffAreaSchema,
  FISCAL_PERIOD_STATUSES,
  FISCAL_YEAR_STATUSES,
  FiscalPeriodStatusSchema,
  FiscalYearStatusSchema,
  GL_ACCOUNT_TYPES,
  GL_BOOKS_STATES,
  GL_SIDES,
  GlAccountTypeSchema,
  GlBooksStateSchema,
  GlSideSchema,
  LATE_DATE_POLICIES,
  LateDatePolicySchema,
} from './books.js';
import { GL_LINK_OWNERS } from './link-owners.js';

const valid = {
  eventType: 'finance.employee_payout.confirmed',
  sourceType: 'employee_payout',
  sourceId: '00000000-0000-4000-8000-000000000001',
  accountingDate: '2026-11-09',
  documentDate: '2026-11-09',
  currency: 'NPR',
  fxRate: '1',
  components: [{ key: 'reimbursement', amount: '1500.00', amountNpr: '1500.00' }],
};

describe('event schema', () => {
  it('parses a valid v2 event and refuses a zero, negative or three-decimal amount', () => {
    expect(PostingEventV2Schema.safeParse(valid).success).toBe(true);
    for (const amount of ['0', '-5.00', '1.005']) {
      const event = { ...valid, components: [{ ...valid.components[0], amount }] };
      expect(PostingEventV2Schema.safeParse(event).success).toBe(false);
    }
  });

  it('refuses an unknown field and a bad date', () => {
    expect(PostingEventV2Schema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(PostingEventV2Schema.safeParse({ ...valid, accountingDate: '2026-13-01' }).success).toBe(
      false,
    );
  });
});

const FINANCE_NAMES = [
  'invoice_issued',
  'debit_note_issued',
  'credit_note_issued',
  'payment_verified',
  'payment_reversed',
  'allocation',
  'allocation_reversed',
  'vendor_bill_posted',
  'vendor_debit_note_issued',
  'vendor_payment_made',
  'finance.vendor_payment.reversed',
  'finance.vendor_credit_note.posted',
  'finance.employee_payout.confirmed',
  'finance.employee_payout.reversed',
  'finance.employee_refund.confirmed',
  'finance.employee_refund.reversed',
  'finance.tax_payment.confirmed',
  'finance.tax_payment.reversed',
  'finance.payroll_run.locked',
  'finance.payroll_run.superseded',
  'finance.bank_entry.confirmed',
  'finance.bank_entry.reversed',
  'finance.receipt.deposit_assigned',
  'finance.tax_return.filed',
  'finance.tax_return.reversed',
  'finance.fx_revaluation.posted',
  'finance.fx_revaluation.reversed',
  'finance.depreciation.posted',
  'finance.depreciation.reversed',
  'finance.asset.disposed',
  'finance.manual_journal.posted',
  'finance.opening_item.recorded',
  'finance.year.closed',
  'finance.year.reopened',
  'finance.receipt.deposit_reversed',
];

const AS_BUILT = [
  'invoice_issued',
  'debit_note_issued',
  'credit_note_issued',
  'payment_verified',
  'payment_reversed',
  'allocation',
  'allocation_reversed',
  'vendor_bill_posted',
  'vendor_payment_made',
  'vendor_debit_note_issued',
];

describe('registry', () => {
  it('has no duplicate event type and no duplicate component key within an event', () => {
    expect(new Set(POSTING_EVENT_TYPES.map((e) => e.eventType)).size).toBe(
      POSTING_EVENT_TYPES.length,
    );
    for (const entry of POSTING_EVENT_TYPES) {
      const keys = entry.components.map((c) => c.key);
      expect(new Set(keys).size, entry.eventType).toBe(keys.length);
    }
  });

  it('declares the 35 Finance event types in order', () => {
    expect(FINANCE_POSTING_EVENTS.map((e) => e.eventType)).toEqual(FINANCE_NAMES);
    for (const entry of FINANCE_POSTING_EVENTS) {
      expect(entry.owner).toBe('finance');
      for (const component of entry.components) expect(component.required).toBe(false);
    }
  });

  it('keeps the ten as-built names in the registry as Finance events', () => {
    expect([...AS_BUILT_POSTING_EVENT_TYPES]).toEqual(AS_BUILT);
    for (const name of AS_BUILT) expect(postingEventType(name)?.owner).toBe('finance');
  });

  it('returns undefined for an unknown event type', () => {
    expect(postingEventType('nothing.here')).toBeUndefined();
    expect(postingEventType('finance.year.closed')?.sourceTypes).toEqual(['fiscal_year_close']);
  });

  it('names only registered event types in reversedBy', () => {
    for (const entry of POSTING_EVENT_TYPES) {
      if (entry.reversedBy === undefined) continue;
      const reversal = postingEventType(entry.reversedBy);
      expect(reversal, entry.reversedBy).toBeDefined();
      expect(reversal?.components).toHaveLength(0);
    }
  });

  it('merges the People and Supply arrays with their owners', () => {
    for (const entry of PEOPLE_POSTING_EVENTS) {
      expect(entry.owner).toBe('people');
      expect(POSTING_EVENT_TYPES).toContain(entry);
    }
    for (const entry of SUPPLY_POSTING_EVENTS as readonly PostingEventType[]) {
      expect(entry.owner).toBe('supply');
    }
    expect(postingEventType('people.expense_claim.approved')).toBeDefined();
  });
});

describe('account roles and link owners', () => {
  it('lists 32 account roles in key order with a valid account type', () => {
    expect(GL_ACCOUNT_ROLES).toHaveLength(32);
    expect(GL_ACCOUNT_ROLES.map((r) => r.key)).toEqual([...GL_ACCOUNT_ROLE_KEYS]);
    for (const role of GL_ACCOUNT_ROLES) {
      expect(GL_ACCOUNT_TYPES as readonly string[]).toContain(role.accountType);
    }
    expect(GL_ACCOUNT_ROLES.filter((r) => r.required).map((r) => r.key)).toEqual([
      'ar_control',
      'customer_advances',
      'ap_control',
      'vendor_advances',
      'vat_output',
      'vat_input',
      'tds_payable',
      'tds_receivable',
      'bank_unassigned',
      'revenue_goods',
      'revenue_services',
      'fx_realized',
      'rounding',
    ]);
  });

  it('K9 lists the nine link owner types once each', () => {
    expect(GL_LINK_OWNERS.map((o) => o.ownerType)).toEqual([
      'expense_account',
      'company_bank_account',
      'cash_account',
      'withholding_code',
      'asset_class',
      'payroll_component',
      'catalog_category',
      'gl_account',
      'travel_advance',
    ]);
    expect(GL_LINK_OWNERS.find((o) => o.ownerType === 'travel_advance')).toEqual({
      ownerType: 'travel_advance',
      label: 'Travel advance',
      purposes: [],
      lane: 'people',
    });
    expect(GL_LINK_OWNERS.find((o) => o.ownerType === 'catalog_category')?.lane).toBe('supply');
  });
});

describe('books lists and barrel', () => {
  it.each([
    ['FISCAL_YEAR_STATUSES', FISCAL_YEAR_STATUSES, FiscalYearStatusSchema, ['open', 'closed']],
    [
      'FISCAL_PERIOD_STATUSES',
      FISCAL_PERIOD_STATUSES,
      FiscalPeriodStatusSchema,
      ['open', 'soft_closed', 'hard_closed'],
    ],
    ['GL_BOOKS_STATES', GL_BOOKS_STATES, GlBooksStateSchema, ['setup', 'trial', 'live']],
    [
      'LATE_DATE_POLICIES',
      LATE_DATE_POLICIES,
      LateDatePolicySchema,
      ['refuse', 'first_open_period'],
    ],
    [
      'ADVISER_SIGNOFF_AREAS',
      ADVISER_SIGNOFF_AREAS,
      AdviserSignoffAreaSchema,
      [
        'chart',
        'posting_rules',
        'vat',
        'tds',
        'fx',
        'depreciation',
        'payroll',
        'statements',
        'opening_balances',
      ],
    ],
    [
      'GL_ACCOUNT_TYPES',
      GL_ACCOUNT_TYPES,
      GlAccountTypeSchema,
      ['asset', 'liability', 'equity', 'income', 'expense'],
    ],
    ['GL_SIDES', GL_SIDES, GlSideSchema, ['debit', 'credit']],
  ] as const)(
    'pins the books value lists and their schemas: %s',
    (_name, list, schema, literal) => {
      expect([...list]).toEqual(literal);
      for (const value of list) expect(schema.safeParse(value).success).toBe(true);
      expect(schema.safeParse('other').success).toBe(false);
    },
  );

  it('exports the posting contract from the package root', () => {
    expect(root.POSTING_EVENT_TYPES).toBe(POSTING_EVENT_TYPES);
    expect(root.PostingEventV2Schema).toBe(PostingEventV2Schema);
    expect(root.GL_ACCOUNT_ROLES).toBe(GL_ACCOUNT_ROLES);
    expect(root.GL_LINK_OWNERS).toBe(GL_LINK_OWNERS);
    expect(root.LATE_DATE_POLICIES).toBe(LATE_DATE_POLICIES);
    expect(root.postingEventType).toBe(postingEventType);
  });
});
