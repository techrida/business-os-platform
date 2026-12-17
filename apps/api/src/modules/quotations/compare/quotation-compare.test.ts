import { QuotationCompareDtoSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';
import { withoutCostFigures } from '../drafting/cost-visibility';
import { compareVersions, compareField } from './quotation-compare';
import { id, line, version } from './test/harness';

describe('compareVersions', () => {
  it('marks added, removed and changed lines by position', () => {
    const result = compareVersions(
      version({ lines: [line(1, '50.00'), line(2, null)] }),
      version({
        id: id(12),
        revisionNo: 2,
        lines: [{ ...line(1, '50.00'), quantity: '2.0000', taxable: '200.00' }, line(3, null)],
      }),
      new Map(),
    );
    expect(result.lines.map(({ position, change }) => ({ position, change }))).toEqual([
      { position: 1, change: 'changed' },
      { position: 2, change: 'removed' },
      { position: 3, change: 'added' },
    ]);
    expect(result.lines[0]?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'quantity', change: 'changed' }),
        expect.objectContaining({ key: 'lineTotal', change: 'changed' }),
        expect.objectContaining({ key: 'description', change: 'same' }),
        expect.objectContaining({ key: 'taxCode', from: 'VAT 13%', to: 'VAT 13%' }),
      ]),
    );
    expect(result.lines[1]?.fields).toContainEqual({
      key: 'description',
      label: 'Description',
      from: 'Line 2',
      to: null,
      change: 'removed',
    });
    expect(result.lines[2]?.fields).toContainEqual({
      key: 'description',
      label: 'Description',
      from: null,
      to: 'Line 3',
      change: 'added',
    });
  });
  it('compares totals, terms and schedule', () => {
    const from = version({
      totals: { ...version().totals, total: '113.00' },
      paymentSchedule: [{ label: 'Full payment', percent: '100.0000', amount: '113.00' }],
    });
    const to = version({
      validUntil: '2026-12-15',
      discount: { mode: 'pct', value: '5.0000' },
      paymentSchedule: [
        { label: 'Advance', percent: '50.0000', amount: '113.00' },
        {
          label: 'On delivery',
          percent: '50.0000',
          amount: '113.00',
          dueDescription: 'On handover',
        },
      ],
    });
    const result = compareVersions(from, to, new Map());
    expect(result.totals).toContainEqual({
      key: 'total',
      label: 'Total',
      from: '113.00',
      to: '226.00',
      change: 'changed',
    });
    expect(result.terms).toContainEqual(
      expect.objectContaining({ key: 'validUntil', change: 'changed' }),
    );
    expect(result.terms).toContainEqual({
      key: 'quotationDiscount',
      label: 'Quotation discount',
      from: null,
      to: '5%',
      change: 'added',
    });
    expect(result.schedule).toEqual([
      {
        key: 'milestone-1',
        label: 'Milestone 1',
        from: 'Full payment: 100%',
        to: 'Advance: 50%',
        change: 'changed',
      },
      {
        key: 'milestone-2',
        label: 'Milestone 2',
        from: null,
        to: 'On delivery: 50% (On handover)',
        change: 'added',
      },
    ]);
    expect(compareVersions(to, from, new Map()).schedule[1]?.change).toBe('removed');
  });
  it('leaves out cost figures the viewer cannot see', () => {
    const a = version({ lines: [line(1, '50.00')] });
    const b = version({ lines: [line(1, '60.00')] });
    const hidden = compareVersions(withoutCostFigures(a), withoutCostFigures(b), new Map());
    expect(hidden.lines.flatMap((l) => l.fields).some((f) => f.key === 'unitCost')).toBe(false);
    expect(hidden.totals.some((f) => ['internalCostTotal', 'marginPct'].includes(f.key))).toBe(
      false,
    );
    const visible = compareVersions(a, b, new Map());
    expect(visible.lines[0]?.fields).toContainEqual(
      expect.objectContaining({ key: 'unitCost', from: '50.00', to: '60.00', change: 'changed' }),
    );
    expect(visible.totals.map((f) => f.key)).toEqual(
      expect.arrayContaining(['internalCostTotal', 'marginPct']),
    );
    expect(
      compareVersions(version({ lines: [line(1, null)] }), a, new Map()).lines[0]?.fields,
    ).toContainEqual(expect.objectContaining({ key: 'unitCost', from: null, change: 'added' }));
  });
  it('gives no change for two equal contents', () => {
    const a = version();
    const result = compareVersions(a, version({ id: id(12), revisionNo: 2 }), new Map());
    expect(result.lines.every((l) => l.change === 'same')).toBe(true);
    expect(
      [
        ...result.lines.flatMap((l) => l.fields),
        ...result.totals,
        ...result.terms,
        ...result.schedule,
      ].every((f) => f.change === 'same'),
    ).toBe(true);
    expect(result.from.revisionNo).toBe(1);
    expect(result.to.revisionNo).toBe(2);
    expect(QuotationCompareDtoSchema.parse(result)).toEqual(result);
  });
  it('shows rich text as plain text and names payment terms', () => {
    const result = compareVersions(
      version({ scope: '<p>Phase one</p>', paymentTermId: id(40) }),
      version({ scope: '<p>Phase one</p><p>Phase two</p>', paymentTermId: id(41) }),
      new Map([[id(40), 'Net 30']]),
    );
    expect(result.terms).toContainEqual({
      key: 'scope',
      label: 'Scope',
      from: 'Phase one',
      to: 'Phase one\nPhase two',
      change: 'changed',
    });
    expect(result.terms).toContainEqual({
      key: 'paymentTerm',
      label: 'Payment terms',
      from: 'Net 30',
      to: 'Inactive payment term',
      change: 'changed',
    });
  });
  it('classifies null, empty and changed values without numeric coercion', () => {
    expect(compareField('x', 'X', null, null).change).toBe('same');
    expect(compareField('x', 'X', null, '').change).toBe('added');
    expect(compareField('x', 'X', '', null).change).toBe('removed');
    expect(compareField('x', 'X', '1.0', '1.00').change).toBe('changed');
  });
});
