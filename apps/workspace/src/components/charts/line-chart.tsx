'use client';

import { useRouter } from 'next/navigation';
import { lazy, Suspense } from 'react';

import { Skeleton } from '@/components/ui/panel';

import { ChartTable } from './chart-table';
import styles from './charts.module.css';
import type { ChartSeries, ChartValueKind } from './types';

const Lazy = lazy(() => import('./chart-client'));

/** One series (one currency) as a line over its table. Several currencies draw several charts. */
export function LineChart({
  series,
  xLabel,
  valueKind,
  caption,
}: {
  series: ChartSeries;
  xLabel: string;
  valueKind: ChartValueKind;
  caption: string;
}) {
  const router = useRouter();
  return (
    <figure className={styles.figure} aria-label={caption}>
      <div aria-hidden="true">
        <Suspense fallback={<Skeleton height={240} />}>
          <Lazy
            kind="line"
            series={[series]}
            height={240}
            onPointClick={(href) => router.push(href)}
          />
        </Suspense>
      </div>
      <ChartTable series={[series]} xLabel={xLabel} valueKind={valueKind} caption={caption} />
    </figure>
  );
}
