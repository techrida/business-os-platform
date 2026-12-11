import { expect, it } from 'vitest';
import type { ReportTileDto, ReportListItem } from '@bos/contracts';
import { tileCards } from './tiles';
const tile = (key: string, reportKey: string): ReportTileDto => ({
  key,
  reportKey,
  label: key,
  values: [{ currency: null, value: '0' }],
});
const item = (key: string, href: string | null): ReportListItem => ({
  key,
  href,
  title: key,
  definition: key,
  group: 'billing',
  groupHeading: 'Billing',
  canExport: false,
});
it('a tile links to its report or to the linked page', () => {
  const cards = tileCards(
    [tile('open_pipeline', 'pipeline'), tile('overdue_receivables', 'receivables_aging')],
    [item('pipeline', null), item('receivables_aging', '/receivables/aging')],
  );
  expect(cards.map((c) => c.href)).toEqual(['/reports/pipeline', '/receivables/aging']);
  expect(cards.map((c) => c.key)).toEqual(['open_pipeline', 'overdue_receivables']);
});
it('a tile whose report is not listed has no link', () => {
  expect(tileCards([tile('active_projects', 'project_status')], [])[0]!.href).toBeUndefined();
});
