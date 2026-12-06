import type { ReportListItem } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { groupReports } from './model';

function item(
  over: Partial<ReportListItem> & Pick<ReportListItem, 'key' | 'title'>,
): ReportListItem {
  return {
    definition: `${over.title} definition.`,
    group: 'commercial',
    groupHeading: 'Commercial',
    canExport: false,
    href: null,
    ...over,
  };
}

const lostDeals = item({ key: 'lost_deals', title: 'Lost deals', href: '/reports/lost-deals' });
const pipeline = item({ key: 'pipeline', title: 'Pipeline' });
const aging = item({
  key: 'receivables_aging',
  title: 'Receivables aging',
  group: 'billing',
  groupHeading: 'Billing',
  href: '/receivables/aging',
});

describe('groupReports', () => {
  it('groups keep the API order and a card opens its link or its report page', () => {
    const groups = groupReports([lostDeals, pipeline, aging], false);
    expect(groups.map((g) => g.heading)).toEqual(['Commercial', 'Billing']);
    expect(groups[0]?.cards.map((c) => c.href)).toEqual([
      '/reports/lost-deals',
      '/reports/pipeline',
    ]);
    expect(groups[1]?.cards.map((c) => c.href)).toEqual(['/receivables/aging']);
  });

  it('the commercial dashboard card comes first for its holders', () => {
    const shown = groupReports([lostDeals, pipeline, aging], true);
    expect(shown[0]?.cards[0]?.href).toBe('/reports/commercial');
    expect(shown[0]?.cards).toHaveLength(3);

    const hidden = groupReports([lostDeals, pipeline, aging], false);
    expect(hidden.flatMap((g) => g.cards).some((c) => c.href === '/reports/commercial')).toBe(
      false,
    );

    const alone = groupReports([aging], true);
    expect(alone.map((g) => g.heading)).toEqual(['Commercial', 'Billing']);
    expect(alone[0]?.cards.map((c) => c.href)).toEqual(['/reports/commercial']);
  });
});
