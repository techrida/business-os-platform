'use client';

// The one file that imports the chart library. Charts load it lazily, so it never sits in a page's first bundle.
// It is also the one place an amount becomes a number, and only to draw it: the table beside the chart keeps the text.
import { useSyncExternalStore } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import type { ChartSeries } from './types';

const colour = (i: number) => `var(--chart-${(i % 6) + 1})`;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function subscribeToMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeToMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => true,
  );
}

export default function ChartClient({
  kind,
  series,
  height,
  onPointClick,
}: {
  kind: 'bar' | 'stacked-bar' | 'line' | 'sparkline';
  series: readonly ChartSeries[];
  height: number;
  onPointClick?: (href: string) => void;
}) {
  const animate = !useReducedMotion();
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))];
  const data = xs.map((x) => {
    const row: Record<string, string | number> = { x };
    for (const s of series) {
      const point = s.points.find((p) => p.x === x);
      if (point) row[s.key] = Number(point.y);
    }
    return row;
  });
  const hrefAt = (s: ChartSeries, x: string | number | undefined) =>
    s.points.find((p) => p.x === x)?.href ?? null;
  const open = (href: string | null) => {
    if (href !== null) onPointClick?.(href);
  };
  const clickable = (s: ChartSeries) =>
    onPointClick !== undefined && s.points.some((p) => p.href !== null);

  if (kind === 'bar' || kind === 'stacked-bar') {
    return (
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={data} accessibilityLayer={false}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="x" />
          <YAxis />
          <Tooltip />
          {series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              fill={colour(i)}
              {...(kind === 'stacked-bar' ? { stackId: 'stack' } : {})}
              {...(clickable(s) ? { cursor: 'pointer' } : {})}
              isAnimationActive={animate}
              onClick={(_bar, index) => open(hrefAt(s, xs[index]))}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    );
  }

  const sparkline = kind === 'sparkline';
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart
        data={data}
        accessibilityLayer={false}
        {...(series.some(clickable) ? { style: { cursor: 'pointer' } } : {})}
        onClick={(state) => {
          const href = series.map((s) => hrefAt(s, state.activeLabel)).find((h) => h !== null);
          open(href ?? null);
        }}
      >
        {sparkline ? null : <CartesianGrid strokeDasharray="3 3" vertical={false} />}
        <XAxis dataKey="x" hide={sparkline} />
        <YAxis hide={sparkline} />
        {sparkline ? null : <Tooltip />}
        {series.map((s, i) => (
          <Line
            key={s.key}
            type="monotone"
            dataKey={s.key}
            name={s.label}
            stroke={colour(i)}
            strokeWidth={2}
            dot={!sparkline}
            isAnimationActive={animate}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}
