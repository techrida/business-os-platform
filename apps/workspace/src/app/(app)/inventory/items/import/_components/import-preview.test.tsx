import type { StockImportDetail } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../actions', () => ({
  commitStockImportAction: vi.fn(),
  discardStockImportAction: vi.fn(),
}));

import { ImportPreview } from './import-preview';

const ID = '11111111-1111-4111-8111-111111111111';
const ADJUSTMENT = '22222222-2222-4222-8222-222222222222';

const preview: StockImportDetail = {
  id: ID,
  kind: 'opening_stock',
  status: 'previewed',
  fileName: 'opening-stock.csv',
  rowCount: 3,
  validCount: 2,
  createdCount: 0,
  duplicateCount: 0,
  errorCount: 1,
  warehouseId: ID,
  adjustmentId: null,
  createdByName: 'Asha Rai',
  createdAt: '2026-12-16T06:00:00.000Z',
  committedAt: null,
  rows: [
    { line: 2, status: 'valid', issues: [], values: {}, recordId: null },
    { line: 3, status: 'valid', issues: [], values: {}, recordId: null },
    {
      line: 4,
      status: 'error',
      issues: [
        {
          column: 'opening_case',
          message: 'Enter this case on the adjustment form: it needs an expense account',
        },
      ],
      values: {},
      recordId: null,
    },
  ],
};

describe('ImportPreview', () => {
  it('shows the counts, row issues and the right actions', () => {
    const html = renderToStaticMarkup(<ImportPreview detail={preview} />);

    expect(html).toContain('3 rows: 2 ready, 0 already exist, 1 need fixing');
    expect(html).toContain('Import 2 rows');
    expect(html).toContain('Discard');
    expect(html).toContain(
      'opening case: Enter this case on the adjustment form: it needs an expense account',
    );
  });

  it('shows the adjustment link without actions after committing opening stock', () => {
    const html = renderToStaticMarkup(
      <ImportPreview
        detail={{
          ...preview,
          status: 'committed',
          validCount: 0,
          createdCount: 2,
          errorCount: 0,
          adjustmentId: ADJUSTMENT,
          rows: [{ line: 2, status: 'created', issues: [], values: {}, recordId: ADJUSTMENT }],
        }}
      />,
    );

    expect(html).toContain('href="/inventory/adjustments/22222222-2222-4222-8222-222222222222"');
    expect(html).toContain('Open the adjustment');
    expect(html).not.toMatch(/<button(?:\s|>)/);
  });
});
