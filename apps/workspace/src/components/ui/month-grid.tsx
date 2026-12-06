'use client';

import { BS_MONTH_NAMES_EN, bsMonthRange, kathmanduDateString } from '@bos/locale';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';

import { Badge } from './badge';
import styles from './month-grid.module.css';

// One BS month as a grid (P7 unit H09; names/people/ui.md section 2). Every lane uses it as is: holidays, team leave,
// attendance and the period calendar pass their own days, notes and badges. Dates are AD strings; the cell number is
// the BS day.

export type MonthGridTone =
  'neutral' | 'info' | 'success' | 'warning' | 'pending' | 'error' | 'disabled';
export interface MonthGridBadge {
  key: string;
  label: string;
  tone?: MonthGridTone;
  href?: string;
}
export interface MonthGridDay {
  date: string;
  kind?: 'workday' | 'weekend' | 'holiday';
  note?: string;
  badges?: readonly MonthGridBadge[];
}
export interface MonthGridProps {
  label: string;
  bsYear: number;
  bsMonth: number;
  days: readonly MonthGridDay[];
  prevHref?: string;
  nextHref?: string;
  onSelectRange?: (from: string, to: string) => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function nextDay(date: string): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}

export function MonthGrid({
  label,
  bsYear,
  bsMonth,
  days,
  prevHref,
  nextHref,
  onSelectRange,
}: MonthGridProps): React.JSX.Element {
  const [pending, setPending] = useState<string | null>(null);
  const { start, end } = bsMonthRange(bsYear, bsMonth);
  const allDays: string[] = [];
  for (let d = start; d <= end; d = nextDay(d)) allDays.push(d);
  const byDate = new Map(days.map((day) => [day.date, day]));
  const monthName = BS_MONTH_NAMES_EN[bsMonth - 1];
  const today = kathmanduDateString(new Date());
  const blanks = new Date(`${start}T00:00:00Z`).getUTCDay();

  function pick(date: string) {
    if (pending === null) {
      setPending(date);
      return;
    }
    const [from, to] = pending <= date ? [pending, date] : [date, pending];
    setPending(null);
    onSelectRange?.(from, to);
  }

  return (
    <section aria-label={label} className={styles.view}>
      <div className={styles.toolbar}>
        <strong aria-live="polite">
          {monthName} {bsYear}
        </strong>
        {prevHref ? <Link href={prevHref}>Previous month</Link> : null}
        {nextHref ? <Link href={nextHref}>Next month</Link> : null}
      </div>
      <div className={styles.scroll}>
        <div
          className={styles.grid}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setPending(null);
          }}
        >
          {WEEKDAYS.map((day) => (
            <div key={day} className={styles.weekday}>
              {day}
            </div>
          ))}
          {Array.from({ length: blanks }, (_, i) => (
            <div key={`blank-${i}`} className={styles.blank} aria-hidden="true" />
          ))}
          {allDays.map((date, index) => {
            const n = index + 1;
            const day = byDate.get(date);
            const kind = day?.kind ?? 'workday';
            const content: ReactNode = (
              <>
                <time
                  dateTime={date}
                  aria-label={`${n} ${monthName} ${bsYear}, ${date}`}
                  aria-current={date === today ? 'date' : undefined}
                >
                  {n}
                </time>
                <span className={styles.ad}>{Number(date.slice(8))}</span>
                {day?.note ? <span className={styles.note}>{day.note}</span> : null}
                {day?.badges?.map((b) => {
                  const badge = <Badge tone={b.tone ?? 'neutral'}>{b.label}</Badge>;
                  return b.href ? (
                    <Link key={b.key} href={b.href}>
                      {badge}
                    </Link>
                  ) : (
                    <span key={b.key}>{badge}</span>
                  );
                })}
              </>
            );
            return (
              <div key={date} className={styles.day} data-kind={kind}>
                {onSelectRange ? (
                  <button
                    type="button"
                    className={styles.pick}
                    aria-pressed={date === pending}
                    onClick={() => pick(date)}
                  >
                    {content}
                  </button>
                ) : (
                  content
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
