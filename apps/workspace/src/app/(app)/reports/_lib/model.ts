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

/** The hub's sections: the API's order kept, and the Commercial dashboard first for those who may open it. */
export function groupReports(
  _items: readonly ReportListItem[],
  _canSeeCommercialDashboard: boolean,
): HubGroup[] {
  throw new Error('not implemented');
}
