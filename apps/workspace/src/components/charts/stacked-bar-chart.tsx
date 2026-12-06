'use client';

import type { JSX } from 'react';

import type { ChartSeries, ChartValueKind } from './types';

/** Every series must share one currency (or all have none): amounts in different currencies never share an axis. */
export function StackedBarChart(_props: {
  series: readonly ChartSeries[];
  xLabel: string;
  valueKind: ChartValueKind;
  caption: string;
}): JSX.Element {
  throw new Error('not implemented');
}
