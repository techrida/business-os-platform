import Link from 'next/link';

import type { PostingEventPickDto, PostingPreviewDto } from '@bos/contracts';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

import { FilterBar } from '@/components/ui/filter-bar';

import { SectionError } from '../ui';
import type { Section } from '../section';

export interface PostingPreviewPaneProps {
  setId: string;
  event: string;
  q: string;
  picks: Section<PostingEventPickDto[]>;
  selectedId: string | null;
  preview: Section<PostingPreviewDto> | null;
}

function previewHref(setId: string, event: string, q: string, docId: string): string {
  const params = new URLSearchParams({ set: setId, event });
  if (q !== '') params.set('q', q);
  params.set('doc', docId);
  return `/settings/posting-rules?${params.toString()}`;
}

function documentText(pick: PostingEventPickDto): string {
  return (
    pick.documentNumber ?? `${pick.sourceType.replaceAll('_', ' ')} ${pick.sourceId.slice(0, 8)}`
  );
}

function JournalPreview({ preview }: { preview: Extract<PostingPreviewDto, { ok: true }> }) {
  if (preview.lines.length === 0)
    return <Alert tone="info">Nothing to post for this document.</Alert>;
  return (
    <Table caption="Journal preview">
      <thead>
        <tr>
          <Th>Account</Th>
          <Th>Part</Th>
          <Th align="end">Debit</Th>
          <Th align="end">Credit</Th>
        </tr>
      </thead>
      <tbody>
        {preview.lines.map((line, index) => (
          <tr key={`${line.accountId}-${line.componentKey ?? ''}-${line.lineNo}-${index}`}>
            <Th scope="row">
              {line.accountCode} {line.accountName}
            </Th>
            <Td>{line.componentKey ?? ''}</Td>
            <Td align="end">{line.side === 'debit' ? money(line.amountNpr) : ''}</Td>
            <Td align="end">{line.side === 'credit' ? money(line.amountNpr) : ''}</Td>
          </tr>
        ))}
        <tr>
          <Th scope="row" colSpan={2}>
            Total
          </Th>
          <Td align="end">{money(preview.totalNpr)}</Td>
          <Td align="end">{money(preview.totalNpr)}</Td>
        </tr>
      </tbody>
    </Table>
  );
}

export function PostingPreviewPane({
  setId,
  event,
  q,
  picks,
  selectedId,
  preview,
}: PostingPreviewPaneProps) {
  return (
    <Panel
      title="Preview"
      description="Pick a stored document to see the journal this set would write for it. Nothing is saved."
    >
      <FilterBar
        search={{ label: 'Document number', name: 'q' }}
        preserve={{ set: setId, event }}
      />
      {!picks.ok ? (
        <SectionError message={picks.message} />
      ) : picks.data.length === 0 ? (
        <EmptyState title="No documents of this kind yet" headingLevel={3} />
      ) : (
        <Table caption="Stored documents">
          <thead>
            <tr>
              <Th>Document</Th>
              <Th>Date</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {picks.data.map((pick) => (
              <tr key={pick.id}>
                <Th scope="row">{documentText(pick)}</Th>
                <Td>{pick.accountingDate}</Td>
                <Td>
                  <Link
                    href={previewHref(setId, event, q, pick.id)}
                    aria-current={pick.id === selectedId ? 'true' : undefined}
                  >
                    Preview
                  </Link>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {preview === null ? null : !preview.ok ? (
        <SectionError message={preview.message} />
      ) : preview.data.ok ? (
        <JournalPreview preview={preview.data} />
      ) : (
        <Alert tone="warning" role="status" title="This document would not post">
          {preview.data.reason}
        </Alert>
      )}
    </Panel>
  );
}
