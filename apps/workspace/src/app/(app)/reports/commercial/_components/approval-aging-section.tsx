import type { ReportResult } from '@bos/contracts';
import { ReportSection } from './report-section';
export function ApprovalAgingSection(props: {
  result: ReportResult | null;
  problem: string | null;
  exportHref: string | null;
}) {
  return <ReportSection {...props} title="Approvals waiting" xLabel="Age" toggles={[]} />;
}
