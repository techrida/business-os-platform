// Contract test of the procurement reports and the Buying desk (P7 unit S12).
// Run: pnpm --filter @bos/contracts exec vitest run src/supply/procurement-reports.test.ts
import { describe, expect, it } from 'vitest';

import {
  BuyingDeskViewSchema,
  ProcurementReportExportQuerySchema,
  ProcurementReportNameSchema,
  ProcurementReportQuerySchema,
} from './procurement-reports.js';

const desk = {
  prsAwaitingSourcing: 1,
  rfqsClosingSoon: 2,
  posAwaitingReceipt: 3,
  emergencyReviewsDue: 4,
};

describe('procurement report contracts (P7 S12)', () => {
  it('parses report queries and the desk', () => {
    expect(ProcurementReportQuerySchema.parse({ status: 'issued' })).toEqual({
      status: ['issued'],
      limit: 25,
      offset: 0,
    });
    expect(ProcurementReportQuerySchema.safeParse({ from: '2026-13-01' }).success).toBe(false);
    expect(ProcurementReportExportQuerySchema.safeParse({ limit: '25' }).success).toBe(false);
    expect(ProcurementReportNameSchema.safeParse('stock').success).toBe(false);
    expect(ProcurementReportNameSchema.safeParse('open-commitments').success).toBe(true);
    expect(BuyingDeskViewSchema.safeParse(desk).success).toBe(true);
    expect(BuyingDeskViewSchema.safeParse({ ...desk, extra: 1 }).success).toBe(false);
  });
});
