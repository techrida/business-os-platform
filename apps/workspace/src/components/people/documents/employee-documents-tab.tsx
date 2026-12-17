import type { EmployeeDocumentDto, EmployeeDocumentTypeDto } from '@bos/contracts';
import type { ReactNode } from 'react';

import type { EmployeeTabPanelProps } from '@/components/people/employee-tab-panels';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { listEmployeeDocuments, listEmployeeDocumentTypes } from '@/lib/api-employee-documents';

import { AddDocumentDialog } from './add-document-dialog';
import { DocumentTypesDialog } from './document-types-dialog';
import { DocumentsTable } from './documents-table';
import { EditDocumentDialog } from './edit-document-dialog';
import { RemoveDocumentButton } from './remove-document-button';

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
        <DocumentsTable
          documents={documents}
          caption="Documents"
          minWidth={850}
          showVisibility
          renderExtraActions={
            canWrite
              ? (document) => (
                  <>
                    <EditDocumentDialog
                      employeeId={employeeId}
                      document={document}
                      types={types}
                      canRestricted={canRestricted}
                    />
                    <RemoveDocumentButton employeeId={employeeId} document={document} />
                  </>
                )
              : undefined
          }
        />
      )}
    </Panel>
  );
}
