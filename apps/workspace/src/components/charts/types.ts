// Shapes the chart kit draws (unit C03). Amounts stay decimal text; only chart-client turns them into numbers to draw.
import type { Currency } from '@bos/contracts';

export interface ChartPoint {
  x: string;
  y: string;
  href: string | null;
}

export interface ChartSeries {
  key: string;
  label: string;
  currency: Currency | null;
  points: readonly ChartPoint[];
}

export type ChartValueKind = 'number' | 'money';
