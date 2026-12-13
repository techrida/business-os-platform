import type { ReportResult } from '@bos/contracts';

import { ReportSection } from './report-section';

/** Open deals by stage or by owner. */
export function PipelineSection({
  result,
  problem,
  by,
  hrefFor,
  exportHref = null,
}: {
  exportHref?: string | null;
  result: ReportResult | null;
  problem: string | null;
  by: 'stage' | 'owner';
  hrefFor: (by: 'stage' | 'owner') => string;
}) {
  return (
    <ReportSection
      title="Pipeline"
      result={result}
      exportHref={exportHref}
      problem={problem}
      xLabel={by === 'stage' ? 'Stage' : 'Owner'}
      toggles={[
        { label: 'By stage', href: hrefFor('stage'), current: by === 'stage' },
        { label: 'By owner', href: hrefFor('owner'), current: by === 'owner' },
      ]}
    />
  );
}
