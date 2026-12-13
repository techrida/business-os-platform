import type { PayablesDueRowDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';
import {
  agingFilters,
  defaultStatementPeriod,
  isReportDate,
  selectionProblem,
} from './payables-aging';

const row = (patch: Partial<PayablesDueRowDto> = {}): PayablesDueRowDto => ({
  openItemId: 'i',
  billId: 'b',
  billNumber: 'B1',
  vendor: { id: 'v', name: 'Vendor' },
  dueDate: '2026-12-05',
  currency: 'NPR',
  outstanding: '1000.00',
  requested: '300.00',
  payable: '700.00',
  projectId: null,
  onHold: false,
  ...patch,
});
describe('payables report helpers', () => {
  it('W7 selectionProblem gives each reason in order', () => {
    expect(selectionProblem([])).toBe('Choose at least one bill.');
    expect(selectionProblem(Array.from({ length: 201 }, () => row({ onHold: true })))).toBe(
      'Choose at most 200 bills.',
    );
    expect(selectionProblem([row(), row({ currency: 'INR', onHold: true })])).toBe(
      'Choose bills of one vendor in one currency.',
    );
    expect(selectionProblem([row({ onHold: true, payable: '0.00' })])).toBe(
      'This vendor needs an active account in this entity and a verified bank account before its bills can be requested.',
    );
    expect(selectionProblem([row({ payable: '0.00' })])).toBe(
      'A chosen bill is already fully requested.',
    );
    expect(selectionProblem([row()])).toBeNull();
    expect(defaultStatementPeriod('2026-12-05')).toEqual({ from: '2026-09-06', to: '2026-12-05' });
  });
  it('drops repeated, unknown and malformed filters', () => {
    expect(
      agingFilters({ asOf: ['2026-12-05'], currency: 'EUR', vendorId: 'bad', projectId: 'bad' }),
    ).toEqual({});
    expect(agingFilters({ asOf: '2026-02-30' })).toEqual({});
    expect(agingFilters({ asOf: '2026-12-05', currency: 'NPR' })).toEqual({
      asOf: '2026-12-05',
      currency: 'NPR',
    });
  });
  it('keeps only real calendar days', () => {
    for (const bad of [
      '2026-02-29',
      '2026-02-30',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-12-5',
      '05-12-2026',
      '',
    ])
      expect(isReportDate(bad)).toBe(false);
    expect(isReportDate(['2026-12-05'])).toBe(false);
    expect(isReportDate(undefined)).toBe(false);
    expect(isReportDate('2026-12-05')).toBe(true);
    expect(isReportDate('2028-02-29')).toBe(true);
  });
});
