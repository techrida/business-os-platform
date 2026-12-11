// Contracts of the executive tiles (unit C05). Run with:
// pnpm --filter @bos/contracts exec vitest run src/reports-c05.test.ts
import { describe, expect, it } from 'vitest';

import { ReportTileDtoSchema, ReportTileValueSchema } from './reports.js';

describe('report tile contracts', () => {
  it('tile values are decimal text with an optional currency', () => {
    expect(ReportTileValueSchema.safeParse({ currency: null, value: '7' }).success).toBe(true);
    expect(ReportTileValueSchema.safeParse({ currency: 'NPR', value: '-12.50' }).success).toBe(
      true,
    );
    expect(ReportTileValueSchema.safeParse({ currency: null, value: '1e3' }).success).toBe(false);
    expect(
      ReportTileDtoSchema.safeParse({
        key: 'open_pipeline',
        label: 'Open pipeline',
        reportKey: 'pipeline',
        values: [],
      }).success,
    ).toBe(false);
  });
});
