// Pure rules of the procurement reports: the nine catalogue entries, the cell formats and the CSV export.
// No database. Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/reports/procurement-report.rules.test.ts
import { PROCUREMENT_REPORT_NAMES } from '@bos/contracts';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  PROCUREMENT_REPORTS,
  assertExportSize,
  percent1,
  reportCsv,
  statusText,
  toReportColumns,
} from './procurement-report.rules';

const catalogue = [
  [
    'purchase-requests',
    'purchase_requests',
    'Purchase requests',
    'Every purchase request with its status, requester and estimated total.',
  ],
  [
    'rfqs',
    'rfqs',
    'Requests for quotation',
    'Every request for quotation with its deadline, invited vendors and quotes received.',
  ],
  [
    'comparisons',
    'rfq_comparisons',
    'Quotation comparisons',
    'The recommended quotation of each request for quotation against the other quotes.',
  ],
  [
    'purchase-orders',
    'purchase_orders',
    'Purchase orders',
    'Every purchase order with its vendor, total, received and remaining value.',
  ],
  [
    'receipts',
    'goods_receipts',
    'Goods receipts',
    'Every goods receipt with its purchase order, date and lines.',
  ],
  ['bills', 'vendor_bills', 'Vendor bills', 'Every vendor bill with its match result and status.'],
  [
    'open-commitments',
    'open_commitments',
    'Open commitments',
    'Value ordered and not yet received, by purchase order.',
  ],
  [
    'vendor-performance',
    'vendor_performance',
    'Vendor performance',
    'On-time delivery and price difference from the estimate, by vendor.',
  ],
  [
    'project-purchases',
    'project_purchases',
    'Purchases by project',
    'Purchase requests and orders linked to a project.',
  ],
];

describe('PROCUREMENT_REPORTS', () => {
  it('lists nine reports with the catalogue titles', () => {
    expect(PROCUREMENT_REPORTS.map((report) => report.name)).toEqual([...PROCUREMENT_REPORT_NAMES]);
    expect(
      PROCUREMENT_REPORTS.map((report) => [
        report.name,
        report.key,
        report.title,
        report.definition,
      ]),
    ).toEqual(catalogue);
  });
});

describe('percent1', () => {
  it('percent to one place and null on zero', () => {
    expect(percent1('100', '1900')).toBe('5.3');
    expect(percent1('0', '0')).toBeNull();
    expect(percent1('1', '1')).toBe('100.0');
  });
});

describe('statusText', () => {
  it('status words', () => {
    expect(statusText('partially_received')).toBe('Partially received');
    expect(statusText('dept_approved')).toBe('Dept approved');
  });
});

describe('reportCsv', () => {
  it('CSV guards formulas and uses labels', () => {
    expect(
      reportCsv([{ key: 'a', label: 'Vendor', kind: 'text' }], [{ a: '=SUM(1)' }, { a: null }]),
    ).toBe('\uFEFF"Vendor"\r\n"\'=SUM(1)"\r\n""\r\n');
  });
});

describe('toReportColumns', () => {
  it('maps column kinds for the catalogue', () => {
    expect(
      toReportColumns([
        { key: 'lines', label: 'Lines', kind: 'quantity' },
        { key: 'number', label: 'Number', kind: 'link' },
      ]),
    ).toEqual([
      { key: 'lines', label: 'Lines', kind: 'number' },
      { key: 'number', label: 'Number', kind: 'text' },
    ]);
  });
});

describe('assertExportSize', () => {
  it('refuses an export above the cap', () => {
    expect(() => assertExportSize(10_000)).not.toThrow();

    const above = (() => {
      try {
        assertExportSize(10_001);
      } catch (error) {
        return error;
      }
    })();
    expect(above).toBeInstanceOf(BadRequestException);
    expect((above as BadRequestException).getResponse()).toEqual({
      code: 'bad_request',
      message: 'This export has more than 10,000 rows. Narrow the dates or filters and try again.',
    });

    expect(() => assertExportSize(3, 2)).toThrow(BadRequestException);
  });
});
