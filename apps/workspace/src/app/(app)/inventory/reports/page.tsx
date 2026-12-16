import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { REPORT_PAGES } from './_lib/model';

export const metadata: Metadata = { title: 'Inventory reports · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/inventory/reports';

export default async function InventoryReportsPage() {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  if (!can('inventory.report.read')) {
    return (
      <Page>
        <PageHeader title="Inventory reports" />
        <Alert tone="error" role="status">
          Your roles do not include inventory reports.
        </Alert>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Inventory reports"
        description="Valuation, movements, serial numbers and the other stock registers for this entity. Each report exports to CSV."
      />
      <ul>
        {REPORT_PAGES.map((report) => (
          <li key={report.name}>
            <Link href={`${PATH}/${report.name}`}>{report.title}</Link>
            <p>{report.definition}</p>
          </li>
        ))}
      </ul>
    </Page>
  );
}
