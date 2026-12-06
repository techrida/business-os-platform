'use client';


// One BS month as a grid (P7 unit H09; names/people/ui.md section 2). Every lane uses it as is: holidays, team leave,
// attendance and the period calendar pass their own days, notes and badges. Dates are AD strings; the cell number is
// the BS day.

export type MonthGridTone = 'neutral' | 'info' | 'success' | 'warning' | 'pending' | 'error' | 'disabled';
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

export function MonthGrid(_props: MonthGridProps): React.JSX.Element {
  throw new Error('not implemented');
}
