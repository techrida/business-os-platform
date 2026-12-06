// C19: the aging contract. Six fixed bands (CD10 option b), the query with its defaults, and the row fields for the
// project split, the hold column and the missed-promise count.
import { describe, expect, it } from 'vitest';

import {
  AGING_BUCKETS,
  ArAgingQuerySchema,
  ArAgingReportSchema,
  ArAgingRowSchema,
} from './receivables.js';

const CUSTOMER = '00000000-0000-4000-8000-000000000002';

const buckets = {
  current: '100.00',
  d1_15: '0.00',
  d16_30: '0.00',
  d31_60: '50.00',
  d61_90: '0.00',
  d91_plus: '0.00',
};

const row = {
  customerId: CUSTOMER,
  customerName: 'Acme',
  currency: 'NPR',
  buckets,
  totalOpen: '150.00',
  promiseMissed: false,
  promiseMissedOn: null,
  promiseMissedInvoice: null,
  openPromiseDate: null,
  openPromiseInvoice: null,
  projectId: null,
  projectName: null,
  hasOpenHold: false,
  missedPromises: 0,
};

const report = {
  asOf: '2026-11-09',
  groupBy: 'customer',
  rows: [row],
  totals: [{ currency: 'NPR', buckets, totalOpen: '150.00' }],
};

describe('aging contract', () => {
  it('has six aging bands in order', () => {
    expect(AGING_BUCKETS).toEqual(['current', 'd1_15', 'd16_30', 'd31_60', 'd61_90', 'd91_plus']);
    expect(ArAgingReportSchema.safeParse(report).success).toBe(true);
    const { d16_30: _dropped, ...fiveBands } = buckets;
    expect(
      ArAgingReportSchema.safeParse({ ...report, rows: [{ ...row, buckets: fiveBands }] }).success,
    ).toBe(false);
  });

  it('defaults the aging query and refuses bad values', () => {
    expect(ArAgingQuerySchema.parse({})).toEqual({ groupBy: 'customer', page: 1, limit: 25 });
    for (const bad of [
      { limit: '101' },
      { groupBy: 'month' },
      { asOf: '2026-13-01' },
      { rows: '25' },
    ]) {
      expect(ArAgingQuerySchema.safeParse(bad).success).toBe(false);
    }
    expect(ArAgingQuerySchema.parse({ page: '2', limit: '50' })).toMatchObject({
      page: 2,
      limit: 50,
    });
  });

  it('a row carries project, hold and missed-promise fields', () => {
    const { projectId: _projectId, ...withoutProject } = row;
    expect(ArAgingRowSchema.safeParse(withoutProject).success).toBe(false);
    expect(ArAgingRowSchema.safeParse(row).success).toBe(true);
    expect(ArAgingReportSchema.safeParse({ ...report, groupBy: 'project' }).success).toBe(true);
    expect(ArAgingRowSchema.safeParse({ ...row, missedPromises: -1 }).success).toBe(false);
  });
});
