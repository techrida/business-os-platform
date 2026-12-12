import type { ReportResult } from '@bos/contracts';

import { ChartCard } from '@/components/charts';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';

import { ReportView } from '../../_components/report-view';
import { ExportCsvButton } from './export-csv-button';

/** Pending approvals by how long their current step has waited. */
export function ApprovalAgingSection({
  result,
  problem,
  exportHref,
}: {
  result: ReportResult | null;
  problem: string | null;
  exportHref: string | null;
}) {
  return (
    <ChartCard
      title="Approvals waiting"
      definition={result?.definition ?? ''}
      actions={exportHref ? <ExportCsvButton href={exportHref} /> : undefined}
    >
      {problem !== null || result === null ? (
        <Alert tone="error" role="alert">
          {problem ?? ''}
        </Alert>
      ) : result.rows.length === 0 ? (
        <EmptyState title="Nothing to show for these filters." headingLevel={3} />
      ) : (
        <ReportView result={result} xLabel="Age" />
      )}
    </ChartCard>
  );
}
