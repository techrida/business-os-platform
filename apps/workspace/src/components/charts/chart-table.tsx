import type { JSX } from 'react';

import type { ChartSeries, ChartValueKind } from './types';

/** The table behind every chart: what a screen reader reads, and the numbers a person can copy. */
export function ChartTable(_props: {
  series: readonly ChartSeries[];
  xLabel: string;
  valueKind: ChartValueKind;
  caption: string;
  hidden?: boolean;
}): JSX.Element {
  throw new Error('not implemented');
}
