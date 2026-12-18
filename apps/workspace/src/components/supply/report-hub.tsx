import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

export interface SupplyReportHubEntry {
  name: string;
  title: string;
  definition: string;
}

export async function SupplyReportsHub({
  path,
  title,
  description,
  permission,
  deniedMessage,
  pages,
}: {
  path: string;
  title: string;
  description: string;
  permission: string;
  deniedMessage: string;
  pages: readonly SupplyReportHubEntry[];
}) {
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  if (!can(permission)) {
    return (
      <Page>
        <PageHeader title={title} />
        <Alert tone="error" role="status">
          {deniedMessage}
        </Alert>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader title={title} description={description} />
      <ul>
        {pages.map((report) => (
          <li key={report.name}>
            <Link href={`${path}/${report.name}`}>{report.title}</Link>
            <p>{report.definition}</p>
          </li>
        ))}
      </ul>
    </Page>
  );
}
