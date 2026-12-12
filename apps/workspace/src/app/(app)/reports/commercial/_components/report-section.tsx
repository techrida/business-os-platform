import type { ReportResult } from '@bos/contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { ChartCard } from '@/components/charts';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';

import { ReportView } from '../../_components/report-view';
import styles from '../../_components/reports.module.css';

export interface SectionToggle {
  label: string;
  href: string;
  current: boolean;
}

/** One dashboard section: a chart card with its grouping links, then the report or why it is missing. */
export function ReportSection({
  title,
  result,
  problem,
  toggles,
  xLabel,
  actions,
}: {
  title: string;
  result: ReportResult | null;
  problem: string | null;
  toggles: readonly SectionToggle[];
  xLabel: string;
  /** Extra controls after the grouping links, such as the section's CSV export. */
  actions?: ReactNode;
}) {
  const toolbar = (
    <>
      <nav aria-label={`${title} view`} className={styles.toggles}>
        {toggles.map((t) => (
          <Link key={t.label} href={t.href} aria-current={t.current ? 'true' : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
      {actions}
    </>
  );
  return (
    <ChartCard title={title} definition={result?.definition ?? ''} actions={toolbar}>
      {problem !== null || result === null ? (
        <Alert tone="error" role="alert" title={`${title} could not be loaded`}>
          {problem ?? ''}
        </Alert>
      ) : result.rows.length === 0 ? (
        <EmptyState title="Nothing to show for these filters." headingLevel={3} />
      ) : (
        <ReportView result={result} xLabel={xLabel} />
      )}
    </ChartCard>
  );
}
