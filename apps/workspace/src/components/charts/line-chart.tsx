'use client';

import type { JSX } from 'react';

import type { ChartSeries, ChartValueKind } from './types';

export function LineChart(_props: {
  series: ChartSeries;
  xLabel: string;
  valueKind: ChartValueKind;
  caption: string;
}): JSX.Element {
  throw new Error('not implemented');
}
