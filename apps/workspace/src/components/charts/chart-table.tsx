import Link from 'next/link';

import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

import type { ChartSeries, ChartValueKind } from './types';

/** The table behind every chart: what a screen reader reads, and the numbers a person can copy. */
export function ChartTable({
  series,
  xLabel,
  valueKind,
  caption,
  hidden = false,
}: {
  series: readonly ChartSeries[];
  xLabel: string;
  valueKind: ChartValueKind;
  caption: string;
  hidden?: boolean;
}) {
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))];
  const shown = (s: ChartSeries, y: string) =>
    valueKind === 'money' && s.currency !== null ? money(y, s.currency) : y;
  return (
    <Table caption={caption} minWidth={0} {...(hidden ? { className: 'sr-only' } : {})}>
      <thead>
        <tr>
          <Th>{xLabel}</Th>
          {series.map((s) => (
            <Th key={s.key} align="end">
              {s.label}
            </Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {xs.map((x) => (
          <tr key={x}>
            <Td>{x}</Td>
            {series.map((s) => {
              const point = s.points.find((p) => p.x === x);
              if (!point) {
                return (
                  <Td key={s.key} align="end">
                    -
                  </Td>
                );
              }
              const text = shown(s, point.y);
              return (
                <Td key={s.key} align="end" nowrap>
                  {point.href === null ? text : <Link href={point.href}>{text}</Link>}
                </Td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
