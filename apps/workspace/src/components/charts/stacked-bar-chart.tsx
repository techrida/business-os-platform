'use client';

import { useRouter } from 'next/navigation';
import { lazy, Suspense } from 'react';

import { Skeleton } from '@/components/ui/panel';

import { ChartTable } from './chart-table';
import styles from './charts.module.css';
import type { ChartSeries, ChartValueKind } from './types';

const Lazy = lazy(() => import('./chart-client'));

/** Every series must share one currency (or all have none): amounts in different currencies never share an axis. */
export function StackedBarChart({
  series,
  xLabel,
  valueKind,
  caption,
}: {
  series: readonly ChartSeries[];
  xLabel: string;
  valueKind: ChartValueKind;
  caption: string;
}) {
  const router = useRouter();
  if (new Set(series.map((s) => s.currency)).size > 1) {
    throw new Error('a stacked bar chart cannot mix currencies');
  }
  return (
    <figure className={styles.figure} aria-label={caption}>
      <div aria-hidden="true">
        <Suspense fallback={<Skeleton height={240} />}>
          <Lazy
            kind="stacked-bar"
            series={series}
            height={240}
            onPointClick={(href) => router.push(href)}
          />
        </Suspense>
      </div>
      <ChartTable series={series} xLabel={xLabel} valueKind={valueKind} caption={caption} />
    </figure>
  );
}
