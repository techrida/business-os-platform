// The pure contract text rules (C14): merge values, clauses from a template, edit detection and the content hash.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/contracts/contract-clauses.test.ts
import { MERGE_FIELDS, type TemplateSnapshot } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  clausesEqual,
  clausesFromTemplate,
  contentSha256Of,
  type ContractMergeInput,
  contractMergeValues,
} from './contract-clauses';

const input = (over: Partial<ContractMergeInput> = {}): ContractMergeInput => ({
  contractNumber: 'CON-2083/84-00001',
  title: 'Inventory system rollout',
  contractType: 'fixed_price',
  effectiveFrom: '2026-12-01',
  effectiveTo: '2027-11-30',
  customer: {
    legalName: 'Himal Traders Pvt. Ltd.',
    address: '1 Durbar Marg, Kathmandu',
    panVatNo: '301234567',
  },
  contact: { name: 'Sita Rai', email: 'sita@himal.example' },
  issuer: {
    legalName: 'Techrida Pvt. Ltd.',
    address: '1 Durbar Marg, Kathmandu, Nepal',
    panVatNo: '609876543',
    signatoryName: 'Amanda Vance',
    signatoryTitle: 'Director',
  },
  quotation: {
    number: 'QT-2083-0001 Rev 2',
    scope: 'Supply and install the inventory system',
    paymentSchedule: 'Advance 60%: NPR 6,22,200.60; Delivery 40%: NPR 4,14,800.40',
    paymentTerms: 'Net 30',
    currency: 'NPR',
    total: '1037001.00',
  },
  numberSystem: 'south_asian',
  dateFormat: 'dd MMM yyyy',
  ...over,
});

const QUOTATION_KEYS = [
  'contract.amount',
  'contract.amount_in_words',
  'contract.currency',
  'quotation.number',
  'quotation.scope',
  'quotation.payment_schedule',
  'quotation.payment_terms',
];

const snapshot = (blocks: TemplateSnapshot['blocks']): TemplateSnapshot => ({
  templateId: '00000000-0000-4000-8000-0000000000c1',
  name: 'Fixed price',
  layout: 'banded',
  blocks,
  signatureBlock: {
    companySignatoryLabel: 'For the company',
    customerAcceptanceLabel: 'For the customer',
    showDate: true,
    showStamp: false,
  },
  takenAt: '2026-12-01T00:00:00.000Z',
});

describe('contractMergeValues', () => {
  it('P1 merge values cover exactly the contract fields', () => {
    expect(Object.keys(contractMergeValues(input())).sort()).toEqual(
      [...MERGE_FIELDS.contract].sort(),
    );
  });

  it('P2 quotation values are copied exactly', () => {
    const values = contractMergeValues(input());
    expect(values['contract.amount']).toContain('10,37,001.00');
    expect(values['quotation.number']).toBe('QT-2083-0001 Rev 2');
    expect(values['contract.currency']).toBe('NPR');
    expect(values['contract.number']).toBe('CON-2083/84-00001');
    expect(values['contract.type']).toBe('Fixed price');
    expect(values['customer.legal_name']).toBe('Himal Traders Pvt. Ltd.');
  });

  it('P3 an NDA has empty money fields', () => {
    const values = contractMergeValues(input({ contractType: 'nda', quotation: null }));
    for (const key of QUOTATION_KEYS) expect(values[key], key).toBe('');
    expect(values['contract.type']).toBe('Non-disclosure agreement');
  });
});

describe('clausesFromTemplate', () => {
  it('P4 clauses come from shown blocks with fields merged', () => {
    const values = contractMergeValues(input({ quotation: null, contractType: 'nda' }));
    const clauses = clausesFromTemplate(
      snapshot([
        { key: 'a', title: 'Parties', body: 'Hello {{customer.legal_name}}', shown: true },
        { key: 'b', title: 'Hidden', body: 'Never printed', shown: false },
        { key: 'c', title: 'Price', body: '{{contract.amount}}', shown: true },
      ]),
      values,
    );
    expect(clauses).toEqual([
      { key: 'a', title: 'Parties', body: 'Hello Himal Traders Pvt. Ltd.' },
    ]);
  });

  it('a block with an empty title takes its key as title', () => {
    const clauses = clausesFromTemplate(
      snapshot([{ key: 'scope', title: '', body: 'Text', shown: true }]),
      {},
    );
    expect(clauses).toEqual([{ key: 'scope', title: 'scope', body: 'Text' }]);
  });
});

describe('clausesEqual', () => {
  it('P5 clausesEqual tells an edit', () => {
    const a = [
      { key: 'a', title: 'A', body: 'one' },
      { key: 'b', title: 'B', body: 'two' },
    ];
    expect(
      clausesEqual(
        a,
        a.map((c) => ({ ...c })),
      ),
    ).toBe(true);
    expect(clausesEqual(a, [a[0]!, { ...a[1]!, body: 'changed' }])).toBe(false);
    expect(clausesEqual(a, [a[1]!, a[0]!])).toBe(false);
    expect(clausesEqual(a, [a[0]!])).toBe(false);
  });
});

describe('contentSha256Of', () => {
  it('P6 content hash ignores key order', () => {
    const clauses = [{ key: 'a', title: 'A', body: 'one' }];
    const first = contentSha256Of(clauses, { 'contract.number': 'CON-1', 'contract.title': 'T' });
    const second = contentSha256Of(clauses, { 'contract.title': 'T', 'contract.number': 'CON-1' });
    expect(first.equals(second)).toBe(true);
    expect(first).toHaveLength(32);
    const changed = contentSha256Of([{ ...clauses[0]!, body: 'two' }], {
      'contract.number': 'CON-1',
      'contract.title': 'T',
    });
    expect(changed.equals(first)).toBe(false);
  });
});
