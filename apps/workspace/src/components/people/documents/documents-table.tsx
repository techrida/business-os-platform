import type { EmployeeDocumentDto } from '@bos/contracts';
import type { ReactNode } from 'react';

import { Table, Td, Th } from '@/components/ui/table';
import { when } from '@/lib/kernel-format';

import { EMPLOYEE_DOCUMENT_VISIBILITY_LABELS } from './labels';

/** The scan states a file is still passing through before its bytes may be downloaded. */
const SCANNING = ['awaiting_content', 'quarantined', 'scanning'];

/** The file's own link, only once its scan is clean and its bytes are still stored. */
function downloadHref(document: EmployeeDocumentDto): string | null {
  return document.scanStatus === 'clean' &&
    document.versionId !== null &&
    document.bytesPurgedAt === null
    ? `/api/documents/${encodeURIComponent(document.documentId)}/versions/${encodeURIComponent(document.versionId)}/download`
    : null;
}

function downloadState(document: EmployeeDocumentDto): ReactNode {
  const href = downloadHref(document);
  if (href !== null) {
    return (
      <a href={href} aria-label={`Download ${document.fileName}`}>
        Download
      </a>
    );
  }
  return SCANNING.includes(document.scanStatus) ? 'Scanning' : 'Blocked';
}

export interface DocumentsTableProps {
  documents: readonly EmployeeDocumentDto[];
  caption: string;
  minWidth?: number;
  showVisibility?: boolean;
  actionColumnLabel?: string;
  renderExtraActions?: ((document: EmployeeDocumentDto) => ReactNode) | undefined;
}

export function DocumentsTable({
  documents,
  caption,
  minWidth,
  showVisibility = false,
  actionColumnLabel = 'Actions',
  renderExtraActions,
}: DocumentsTableProps) {
  return (
    <Table caption={caption} {...(minWidth === undefined ? {} : { minWidth })}>
      <thead>
        <tr>
          <Th>Document</Th>
          <Th>Type</Th>
          {showVisibility ? <Th>Visibility</Th> : null}
          <Th>Issued</Th>
          <Th>Expires</Th>
          <Th pinned>
            <span className="sr-only">{actionColumnLabel}</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {documents.map((document) => {
          const state = downloadState(document);
          const extra = renderExtraActions?.(document);
          return (
            <tr key={document.id}>
              <Td>{document.fileName}</Td>
              <Td>{document.docTypeName}</Td>
              {showVisibility ? (
                <Td>{EMPLOYEE_DOCUMENT_VISIBILITY_LABELS[document.visibility]}</Td>
              ) : null}
              <Td>{document.issuedOn === null ? '' : when(document.issuedOn, 'date')}</Td>
              <Td>{document.expiresOn === null ? '' : when(document.expiresOn, 'date')}</Td>
              <Td pinned>
                {extra ? (
                  <>
                    {state}
                    {extra}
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
  );
}
