import { describe, expect, it } from 'vitest';

import { exportHref } from './export-href';

describe('exportHref', () => {
  it('export links carry the dashboard filters', () => {
    expect(exportHref('pipeline', { from: '2026-11-01', currency: 'NPR' }, 'owner')).toBe(
      '/reports/export/pipeline?from=2026-11-01&currency=NPR&groupBy=owner',
    );
    expect(exportHref('pipeline', {})).toBe('/reports/export/pipeline');
  });
});
