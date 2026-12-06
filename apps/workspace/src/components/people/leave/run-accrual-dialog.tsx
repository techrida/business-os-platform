'use client';

/** `value` is 'YYYY-MM-DD..YYYY-MM-DD'. */
export interface AccrualPeriodOption {
  value: string;
  label: string;
}

export interface RunAccrualDialogProps {
  periods: readonly AccrualPeriodOption[];
}

export function RunAccrualDialog(_props: RunAccrualDialogProps): React.JSX.Element {
  throw new Error('not implemented');
}
