import { expect, it } from 'vitest';
import { ReportTileDtoSchema, ReportTileValueSchema } from './reports.js';

it('tile values are decimal text with an optional currency', () => {
  expect(ReportTileValueSchema.parse({ currency: null, value: '7' })).toEqual({
    currency: null,
    value: '7',
  });
  expect(ReportTileValueSchema.parse({ currency: 'NPR', value: '-12.50' })).toEqual({
    currency: 'NPR',
    value: '-12.50',
  });
  expect(ReportTileValueSchema.safeParse({ currency: 'NPR', value: '1e3' }).success).toBe(false);
  expect(
    ReportTileDtoSchema.safeParse({
      key: 'open_pipeline',
      label: 'Open pipeline',
      reportKey: 'pipeline',
      values: [],
    }).success,
  ).toBe(false);
});
