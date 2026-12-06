// Contracts of the reports hub (unit C03). Run with: pnpm --filter @bos/contracts exec vitest run src/reports.test.ts
import { describe, expect, it } from 'vitest';

import { ReportFiltersSchema, ReportPointSchema, ReportResultSchema } from './reports.js';

describe('report contracts', () => {
  it('filters and results parse', () => {
    expect(ReportFiltersSchema.safeParse({ groupBy: '' }).success).toBe(false);
    expect(ReportFiltersSchema.safeParse({ from: '2026-13-01' }).success).toBe(false);
    expect(ReportFiltersSchema.safeParse({ from: '2026-11-01', groupBy: 'stage' }).success).toBe(
      true,
    );
    expect(
      ReportResultSchema.safeParse({
        key: 'pipeline',
        title: 'Pipeline',
        definition: 'Open deals.',
        columns: [{ key: 'group', label: 'Stage', kind: 'text' }],
        rows: [{ group: null, count: 1, value: '100.00' }],
        series: [],
        rowCount: 1,
      }).success,
    ).toBe(true);
    expect(ReportPointSchema.safeParse({ x: 'A', y: '1e3', href: null }).success).toBe(false);
    expect(ReportPointSchema.safeParse({ x: 'A', y: '1000.00', href: null }).success).toBe(true);
  });
});
