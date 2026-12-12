import type { ReportResult } from '@bos/contracts';

import { ReportSection } from './report-section';
import { ExportCsvButton } from './export-csv-button';

/** Open deals by stage or by owner. */
export function PipelineSection({
  result,
  problem,
  by,
  hrefFor,
  exportHref,
}: {
  result: ReportResult | null;
  problem: string | null;
  by: 'stage' | 'owner';
  hrefFor: (by: 'stage' | 'owner') => string;
  exportHref?: string | null;
}) {
  return (
    <ReportSection
      title="Pipeline"
      result={result}
      problem={problem}
      xLabel={by === 'stage' ? 'Stage' : 'Owner'}
      toggles={[
        { label: 'By stage', href: hrefFor('stage'), current: by === 'stage' },
        { label: 'By owner', href: hrefFor('owner'), current: by === 'owner' },
      ]}
      actions={exportHref ? <ExportCsvButton href={exportHref} /> : undefined}
    />
  );
}
