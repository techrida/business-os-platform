// Unit C05: a tile opens its report page, or the linked page when the report lives elsewhere.
import { describe, expect, it } from 'vitest';

import type { ReportTileDto } from '@bos/contracts';

import { tileCards } from './tiles';

const item = (key: string, href: string | null) => ({
  key,
  title: key,
  definition: `${key} definition.`,
  group: 'billing',
  groupHeading: 'Billing',
  canExport: false,
  href,
});

const tile = (key: string, reportKey: string, value: string): ReportTileDto => ({
  key,
  label: key,
  reportKey,
  values: [{ currency: null, value }],
});

describe('tileCards', () => {
  it('a tile links to its report or to the linked page', () => {
    const cards = tileCards(
      [
        tile('open_pipeline', 'pipeline', '7'),
        tile('overdue_receivables', 'receivables_aging', '2'),
      ],
      [item('pipeline', null), item('receivables_aging', '/receivables/aging')],
    );
    expect(cards.map((card) => card.href)).toEqual(['/reports/pipeline', '/receivables/aging']);
  });

  it('a tile whose report is not listed has no link', () => {
    const cards = tileCards(
      [tile('active_projects', 'project_status', '3')],
      [item('pipeline', null)],
    );
    expect(cards[0]?.href).toBeUndefined();
  });
});
