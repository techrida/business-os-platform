import type { EmployeeDocumentDto } from '@bos/contracts';
import type { Metadata } from 'next';

import { DocumentsTable } from '@/components/people/documents/documents-table';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { listEmployeeDocuments } from '@/lib/api-employee-documents';
import { getMyEmployee } from '@/lib/api-employees';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

export const metadata: Metadata = { title: 'My documents · Business OS' };
export const dynamic = 'force-dynamic';

export default async function MyDocumentsPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/me/documents');
  const can = await getPermissionCheck(session);
  let documents: EmployeeDocumentDto[];
  try {
    const me = await getMyEmployee(session);
    documents =
      me.employee === null
        ? []
        : (await listEmployeeDocuments(session, me.employee.id)).filter(
            (d) => d.status === 'active' && d.visibility === 'shared_with_employee',
          );
  } catch {
    return (
      <HubLayout entryId="people.my-record" title="My record" activeHref="/me/documents" can={can}>
        <Alert tone="error" role="alert">
          Could not load your documents. Reload the page.
        </Alert>
      </HubLayout>
    );
  }
  return (
    <HubLayout entryId="people.my-record" title="My record" activeHref="/me/documents" can={can}>
      {documents.length === 0 ? (
        <EmptyState title="No documents shared with you" />
      ) : (
        <DocumentsTable documents={documents} caption="My documents" actionColumnLabel="Action" />
      )}
    </HubLayout>
  );
}
