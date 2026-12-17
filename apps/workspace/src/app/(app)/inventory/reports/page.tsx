import type { Metadata } from 'next';

import { SupplyReportsHub } from '@/components/supply/report-hub';

import { REPORT_PAGES } from './_lib/model';

export const metadata: Metadata = { title: 'Inventory reports · Business OS' };
export const dynamic = 'force-dynamic';

export default async function InventoryReportsPage() {
  return SupplyReportsHub({
    path: '/inventory/reports',
    title: 'Inventory reports',
    description:
      'Valuation, movements, serial numbers and the other stock registers for this entity. Each report exports to CSV.',
    permission: 'inventory.report.read',
    deniedMessage: 'Your roles do not include inventory reports.',
    pages: REPORT_PAGES,
  });
}
