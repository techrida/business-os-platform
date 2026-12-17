import type { DocumentTemplateDto, DocumentTemplateType } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { TabNav } from '@/components/ui/tab-nav';
import { Table, Td, Th } from '@/components/ui/table';

import { CONTRACT_TYPE_LABELS, DOCUMENT_TYPE_LABELS, STATUS_LABELS, STATUS_TONES } from './labels';
import styles from './templates.module.css';

const LAST_CHANGED = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Kathmandu',
});

const TYPES: readonly DocumentTemplateType[] = ['quotation', 'contract'];
const hrefOf = (type: DocumentTemplateType) => `/settings/documents/templates?documentType=${type}`;

/** The template library: one tab per document type, then the rows in the API's order (type, default first, name). */
export function TemplateList({
  templates,
  documentType,
}: {
  templates: readonly DocumentTemplateDto[];
  documentType: DocumentTemplateType;
}) {
  return (
    <div className={styles.library}>
      <TabNav
        sticky={false}
        label="Document type"
        items={TYPES.map((type) => ({ href: hrefOf(type), label: DOCUMENT_TYPE_LABELS[type] }))}
        activeHref={hrefOf(documentType)}
      />
      {templates.length === 0 ? (
        <EmptyState title="No templates yet." icon="inbox" />
      ) : (
        <Table caption="Templates" minWidth={720}>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Document</Th>
              <Th>Type</Th>
              <Th>Status</Th>
              <Th>Default</Th>
              <Th>Last changed</Th>
            </tr>
          </thead>
          <tbody>
            {templates.map((t) => (
              <tr key={t.id}>
                <Td>
                  <a href={`/settings/documents/templates/${t.id}`}>{t.name}</a>
                </Td>
                <Td>{DOCUMENT_TYPE_LABELS[t.documentType]}</Td>
                <Td>{t.contractType === null ? '—' : CONTRACT_TYPE_LABELS[t.contractType]}</Td>
                <Td>
                  <Badge tone={STATUS_TONES[t.status]}>{STATUS_LABELS[t.status]}</Badge>
                </Td>
                <Td>{t.isDefault ? 'Default' : ''}</Td>
                <Td>
                  <time dateTime={t.updatedAt}>{LAST_CHANGED.format(new Date(t.updatedAt))}</time>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
