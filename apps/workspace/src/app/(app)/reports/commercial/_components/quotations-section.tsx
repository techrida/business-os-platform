import type { ReportResult } from '@bos/contracts';

import { ReportSection } from './report-section';

/** Quotations by status: counted, or their totals in each currency. */
export function QuotationsSection({
  result,
  problem,
  by,
  hrefFor,
  exportHref = null,
}: {
  exportHref?: string | null;
  result: ReportResult | null;
  problem: string | null;
  by: 'status' | 'value';
  hrefFor: (by: 'status' | 'value') => string;
}) {
  return (
    <ReportSection
      title="Quotations"
      result={result}
      exportHref={exportHref}
      problem={problem}
      xLabel="Status"
      toggles={[
        { label: 'By status', href: hrefFor('status'), current: by === 'status' },
        { label: 'By value', href: hrefFor('value'), current: by === 'value' },
      ]}
    />
  );
}
