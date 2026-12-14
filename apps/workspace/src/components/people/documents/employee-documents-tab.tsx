import type { EmployeeDocumentDto, EmployeeDocumentTypeDto } from '@bos/contracts';
import type { ReactNode } from 'react';

import type { EmployeeTabPanelProps } from '@/components/people/employee-tab-panels';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { listEmployeeDocuments, listEmployeeDocumentTypes } from '@/lib/api-employee-documents';
import { when } from '@/lib/kernel-format';

import { AddDocumentDialog } from './add-document-dialog';
import { DocumentTypesDialog } from './document-types-dialog';
import { EditDocumentDialog } from './edit-document-dialog';
import { EMPLOYEE_DOCUMENT_VISIBILITY_LABELS } from './labels';
import { RemoveDocumentButton } from './remove-document-button';

const SCANNING = ['awaiting_content', 'quarantined', 'scanning'];

const downloadHref = (document: EmployeeDocumentDto): string | null =>
  document.scanStatus === 'clean' && document.versionId !== null && document.bytesPurgedAt === null
    ? `/api/documents/${encodeURIComponent(document.documentId)}/versions/${encodeURIComponent(document.versionId)}/download`
    : null;

export async function EmployeeDocumentsTab({
  session,
  viewer,
  employeeId,
}: EmployeeTabPanelProps): Promise<ReactNode> {
  const canWrite = viewer.grants.has('employee.document.write');
  const canRestricted = viewer.grants.has('employee.document.restricted.read');
  let documents: EmployeeDocumentDto[];
  let types: EmployeeDocumentTypeDto[];
  try {
    [documents, types] = await Promise.all([
      listEmployeeDocuments(session, employeeId),
      canWrite ? listEmployeeDocumentTypes(session) : Promise.resolve([]),
    ]);
  } catch {
    return (
      <Alert tone="error" role="alert">
        Could not load the documents. Reload the page.
      </Alert>
    );
  }

  const actions = canWrite ? (
    <>
      <AddDocumentDialog employeeId={employeeId} types={types} canRestricted={canRestricted} />
      <DocumentTypesDialog types={types} />
    </>
  ) : undefined;

  return (
    <Panel title="Documents" actions={actions}>
      {documents.length === 0 ? (
        <EmptyState title="No documents yet" />
      ) : (
        <Table caption="Documents" minWidth={850}>
          <thead>
            <tr>
              <Th>Document</Th>
              <Th>Type</Th>
              <Th>Visibility</Th>
              <Th>Issued</Th>
              <Th>Expires</Th>
              <Th pinned>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {documents.map((document) => {
              const href = downloadHref(document);
              const state: ReactNode =
                href !== null ? (
                  <a href={href} aria-label={`Download ${document.fileName}`}>
                    Download
                  </a>
                ) : SCANNING.includes(document.scanStatus) ? (
                  'Scanning'
                ) : (
                  'Blocked'
                );
              return (
                <tr key={document.id}>
                  <Td>{document.fileName}</Td>
                  <Td>{document.docTypeName}</Td>
                  <Td>{EMPLOYEE_DOCUMENT_VISIBILITY_LABELS[document.visibility]}</Td>
                  <Td>{document.issuedOn === null ? '' : when(document.issuedOn, 'date')}</Td>
                  <Td>{document.expiresOn === null ? '' : when(document.expiresOn, 'date')}</Td>
                  <Td pinned>
                    {canWrite ? (
                      <>
                        {state}
                        <EditDocumentDialog
                          employeeId={employeeId}
                          document={document}
                          types={types}
                          canRestricted={canRestricted}
                        />
                        <RemoveDocumentButton employeeId={employeeId} document={document} />
                      </>
                    ) : (
                      state
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}
