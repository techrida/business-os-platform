'use client';

// The one file that imports the chart library. Charts load it lazily, so it never sits in a page's first bundle.
import type { JSX } from 'react';

import type { ChartSeries } from './types';

export default function ChartClient(_props: {
  kind: 'bar' | 'stacked-bar' | 'line' | 'sparkline';
  series: readonly ChartSeries[];
  height: number;
  onPointClick?: (href: string) => void;
}): JSX.Element {
  throw new Error('not implemented');
}
