import type { JSX } from 'react';

export interface QuotationRevisionRow {
  id: string;
  revisionNo: number;
  recordedAtText: string;
  totalText: string;
}

export interface QuotationRevisionsProps {
  vendorName: string;
  rows: QuotationRevisionRow[];
}

/** A vendor's earlier quotations, replaced by a revision and kept read-only. Collapsed by default. */
export function QuotationRevisions({
  vendorName,
  rows,
}: QuotationRevisionsProps): JSX.Element | null {
  if (rows.length === 0) return null;
  return (
    <details>
      <summary>{`Earlier revisions from ${vendorName} (${rows.length})`}</summary>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            {`Revision ${r.revisionNo}: ${r.totalText}, recorded ${r.recordedAtText}. Replaced, kept read-only.`}
          </li>
        ))}
      </ul>
    </details>
  );
}
