import type { ReportListItem } from '@bos/contracts';

export interface HubCard {
  key: string;
  title: string;
  definition: string;
  href: string;
}

export interface HubGroup {
  key: string;
  heading: string;
  cards: HubCard[];
}

const COMMERCIAL_DASHBOARD: HubCard = {
  key: 'commercial_dashboard',
  title: 'Commercial dashboard',
  definition: 'Pipeline and quotations on one page, with filters.',
  href: '/reports/commercial',
};

/** The hub's sections: the API's order kept, and the Commercial dashboard first for those who may open it. */
export function groupReports(
  items: readonly ReportListItem[],
  canSeeCommercialDashboard: boolean,
): HubGroup[] {
  const groups = new Map<string, HubGroup>();
  if (canSeeCommercialDashboard) {
    groups.set('commercial', {
      key: 'commercial',
      heading: 'Commercial',
      cards: [COMMERCIAL_DASHBOARD],
    });
  }
  for (const item of items) {
    let group = groups.get(item.group);
    if (group === undefined) {
      group = { key: item.group, heading: item.groupHeading, cards: [] };
      groups.set(item.group, group);
    }
    group.cards.push({
      key: item.key,
      title: item.title,
      definition: item.definition,
      href: item.href ?? `/reports/${item.key}`,
    });
  }
  return [...groups.values()];
}
