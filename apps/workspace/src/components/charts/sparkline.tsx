'use client';

import { useRouter } from 'next/navigation';
import { lazy, Suspense } from 'react';

import { Skeleton } from '@/components/ui/panel';

import { ChartTable } from './chart-table';
import styles from './charts.module.css';
import type { ChartSeries } from './types';

const Lazy = lazy(() => import('./chart-client'));

/** A small line with no axes; its table stays for screen readers only. */
export function Sparkline({ series, label }: { series: ChartSeries; label: string }) {
  const router = useRouter();
  return (
    <figure className={styles.figure} aria-label={label}>
      <div aria-hidden="true">
        <Suspense fallback={<Skeleton height={240} />}>
          <Lazy
            kind="sparkline"
            series={[series]}
            height={240}
            onPointClick={(href) => router.push(href)}
          />
        </Suspense>
      </div>
      <ChartTable
        series={[series]}
        xLabel={label}
        valueKind={series.currency === null ? 'number' : 'money'}
        caption={label}
        hidden
      />
    </figure>
  );
}
