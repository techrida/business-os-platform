import { expect, it } from 'vitest';
import { exportHref } from './export-href';
it('export links carry the dashboard filters', () => {
  expect(exportHref('pipeline', { from: '2026-11-01', currency: 'NPR' }, 'owner')).toBe(
    '/reports/export/pipeline?from=2026-11-01&currency=NPR&groupBy=owner',
  );
  expect(exportHref('pipeline', {})).toBe('/reports/export/pipeline');
  expect(
    exportHref('pipeline', { to: '2026-12-01', owner: 'a b', source: 'web', currency: '' }),
  ).toBe('/reports/export/pipeline?to=2026-12-01&owner=a+b&source=web');
});
