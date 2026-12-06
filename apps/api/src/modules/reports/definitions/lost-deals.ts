// The lost-deal report keeps its own page and service; the hub only links it.
import type { ReportLink } from '../report-link';

export const LOST_DEALS_LINK: ReportLink = {
  key: 'lost_deals',
  title: 'Lost deals',
  group: 'commercial',
  permission: 'crm.opportunity.read',
  href: '/reports/lost-deals',
  definition:
    'Deals now marked Lost, counted by reason and by the month they were lost, over the last 12 months.',
};
