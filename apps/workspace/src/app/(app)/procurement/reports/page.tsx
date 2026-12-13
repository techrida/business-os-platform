import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { REPORT_PAGES } from './_lib/model';

export const metadata: Metadata = { title: 'Procurement reports · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/procurement/reports';

/** The nine procurement reports, each with the sentence that says what its rows are. */
export default async function ProcurementReportsPage() {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);

  if (!can('procurement.report.read')) {
    return (
      <Page>
        <PageHeader title="Procurement reports" />
        <Alert tone="error" role="status">
          Your roles do not include procurement reports.
        </Alert>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Procurement reports"
        description="Registers, open commitments and vendor performance for this entity. Each report exports to CSV."
      />
      <ul>
        {REPORT_PAGES.map((page) => (
          <li key={page.name}>
            <Link href={`${PATH}/${page.name}`}>{page.title}</Link>
            <p>{page.definition}</p>
          </li>
        ))}
      </ul>
    </Page>
  );
}
