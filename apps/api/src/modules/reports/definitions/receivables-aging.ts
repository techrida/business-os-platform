// The receivables aging report keeps its own page and service; the hub only links it.
import type { ReportLink } from '../report-link';

export const RECEIVABLES_AGING_LINK: ReportLink = {
  key: 'receivables_aging',
  title: 'Receivables aging',
  group: 'billing',
  permission: 'ar.read',
  href: '/receivables/aging',
  definition: 'What customers owe, by customer and currency, split by how many days past due.',
};
