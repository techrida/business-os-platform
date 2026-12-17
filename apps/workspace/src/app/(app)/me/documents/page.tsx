import type { EmployeeDocumentDto } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { Table, Td, Th } from '@/components/ui/table';
import { listEmployeeDocuments } from '@/lib/api-employee-documents';
import { getMyEmployee } from '@/lib/api-employees';
import { requireStaffSession } from '@/lib/bff';
import { when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';

export const metadata: Metadata = { title: 'My documents · Business OS' };
export const dynamic = 'force-dynamic';

/** The scan states a file is still passing through before its bytes may be downloaded. */
const SCANNING = ['awaiting_content', 'quarantined', 'scanning'];

/** The file's own link, only once its scan is clean and its bytes are still stored. */
const downloadHref = (d: EmployeeDocumentDto): string | null =>
  d.scanStatus === 'clean' && d.versionId !== null && d.bytesPurgedAt === null
    ? `/api/documents/${encodeURIComponent(d.documentId)}/versions/${encodeURIComponent(d.versionId)}/download`
    : null;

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
        <Table caption="My documents">
          <thead>
            <tr>
              <Th>Document</Th>
              <Th>Type</Th>
              <Th>Issued</Th>
              <Th>Expires</Th>
              <Th pinned>
                <span className="sr-only">Action</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {documents.map((d) => {
              const href = downloadHref(d);
              return (
                <tr key={d.id}>
                  <Td>{d.fileName}</Td>
                  <Td>{d.docTypeName}</Td>
                  <Td>{d.issuedOn === null ? '' : when(d.issuedOn, 'date')}</Td>
                  <Td>{d.expiresOn === null ? '' : when(d.expiresOn, 'date')}</Td>
                  <Td pinned>
                    {href !== null ? (
                      <a href={href} aria-label={`Download ${d.fileName}`}>
                        Download
                      </a>
                    ) : SCANNING.includes(d.scanStatus) ? (
                      'Scanning'
                    ) : (
                      'Blocked'
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </HubLayout>
  );
}
