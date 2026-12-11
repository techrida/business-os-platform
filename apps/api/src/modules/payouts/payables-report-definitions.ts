import type { ReportLink } from '../reports/report-link';

/** The Finance group of the reports hub. Registered once, by this unit; F26 and F27 only add links to it. */
export const FINANCE_REPORT_GROUP = { key: 'finance', heading: 'Finance', order: 60 } as const;

export const PAYABLES_AGING_LINK: ReportLink = {
  key: 'payables_aging',
  title: 'Payables aging',
  group: 'finance',
  permission: 'ap.read',
  href: '/payables/aging',
  definition: 'What is owed to each vendor, by how long it has been due.',
};
