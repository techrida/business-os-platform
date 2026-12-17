import type { Metadata } from 'next';

import { SupplyReportsHub } from '@/components/supply/report-hub';

import { REPORT_PAGES } from './_lib/model';

export const metadata: Metadata = { title: 'Procurement reports · Business OS' };
export const dynamic = 'force-dynamic';

/** The nine procurement reports, each with the sentence that says what its rows are. */
export default async function ProcurementReportsPage() {
  return SupplyReportsHub({
    path: '/procurement/reports',
    title: 'Procurement reports',
    description:
      'Registers, open commitments and vendor performance for this entity. Each report exports to CSV.',
    permission: 'procurement.report.read',
    deniedMessage: 'Your roles do not include procurement reports.',
    pages: REPORT_PAGES,
  });
}
