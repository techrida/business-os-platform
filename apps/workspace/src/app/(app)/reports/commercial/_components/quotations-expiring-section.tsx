import type { ReportResult } from '@bos/contracts';
import Link from 'next/link';

import { ChartCard } from '@/components/charts';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';

import { ReportView } from '../../_components/report-view';
import styles from '../../_components/reports.module.css';
import { ExportCsvButton } from './export-csv-button';

const WINDOWS = [
  { key: 'd7', label: 'Next 7 days' },
  { key: 'd14', label: 'Next 14 days' },
  { key: 'd30', label: 'Next 30 days' },
] as const;

/** Approved or sent quotations whose validity ends within the chosen window. */
export function QuotationsExpiringSection({
  result,
  problem,
  within,
  hrefFor,
  exportHref,
}: {
  result: ReportResult | null;
  problem: string | null;
  within: 'd7' | 'd14' | 'd30';
  hrefFor: (within: 'd7' | 'd14' | 'd30') => string;
  exportHref: string | null;
}) {
  const actions = (
    <>
      <nav aria-label="Quotations expiring window" className={styles.toggles}>
        {WINDOWS.map((window) => (
          <Link
            key={window.key}
            href={hrefFor(window.key)}
            aria-current={window.key === within ? 'true' : undefined}
          >
            {window.label}
          </Link>
        ))}
      </nav>
      {exportHref ? <ExportCsvButton href={exportHref} /> : null}
    </>
  );
  return (
    <ChartCard title="Quotations expiring" definition={result?.definition ?? ''} actions={actions}>
      {problem !== null || result === null ? (
        <Alert tone="error" role="alert">
          {problem ?? ''}
        </Alert>
      ) : result.rows.length === 0 ? (
        <EmptyState title="Nothing to show for these filters." headingLevel={3} />
      ) : (
        <ReportView result={result} xLabel="Window" />
      )}
    </ChartCard>
  );
}
