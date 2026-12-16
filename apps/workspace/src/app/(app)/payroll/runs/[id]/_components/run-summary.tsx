import type { PayrollRunDetailDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { FactList, Panel, type Fact } from '@/components/ui/panel';

import { statusBadge } from '../../_components/run-table';

export function RunSummary({ run }: { run: PayrollRunDetailDto }) {
  const badge = statusBadge(run.status);
  const facts: Fact[] = [
    { key: 'status', label: 'Status', value: <Badge tone={badge.tone}>{badge.label}</Badge> },
    { key: 'employees', label: 'Employees', value: run.totals.employees },
    { key: 'gross', label: 'Gross pay', value: run.totals.gross },
    { key: 'deductions', label: 'Deductions', value: run.totals.deductions },
    {
      key: 'employer',
      label: 'Employer contributions',
      value: run.totals.employerContributions,
    },
    { key: 'net', label: 'Net pay', value: run.totals.net },
    { key: 'calculated', label: 'Calculated at', value: run.calculatedAt ?? '-' },
    { key: 'locked', label: 'Locked at', value: run.lockedAt ?? '-' },
    { key: 'prepared', label: 'Prepared by', value: run.preparedByName },
  ];
  if (run.supersededReason !== null) {
    facts.push({
      key: 'superseded',
      label: 'Superseded reason',
      value: run.supersededReason,
      wide: true,
    });
  }
  return (
    <Panel title="Summary">
      <FactList facts={facts} />
    </Panel>
  );
}
