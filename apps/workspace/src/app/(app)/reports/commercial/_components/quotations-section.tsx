import type { ReportResult } from '@bos/contracts';

import { ReportSection } from './report-section';
import { ExportCsvButton } from './export-csv-button';

/** Quotations by status: counted, or their totals in each currency. */
export function QuotationsSection({
  result,
  problem,
  by,
  hrefFor,
  exportHref,
}: {
  result: ReportResult | null;
  problem: string | null;
  by: 'status' | 'value';
  hrefFor: (by: 'status' | 'value') => string;
  exportHref?: string | null;
}) {
  return (
    <ReportSection
      title="Quotations"
      result={result}
      problem={problem}
      xLabel="Status"
      toggles={[
        { label: 'By status', href: hrefFor('status'), current: by === 'status' },
        { label: 'By value', href: hrefFor('value'), current: by === 'value' },
      ]}
      actions={exportHref ? <ExportCsvButton href={exportHref} /> : undefined}
    />
  );
}
