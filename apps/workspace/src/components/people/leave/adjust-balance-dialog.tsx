'use client';

import type { EmployeeOption } from '@/components/ui/employee-picker';

export interface AdjustBalanceDialogProps {
  /** One item when opened from an employee page. */
  employees: readonly EmployeeOption[];
  types: readonly { id: string; name: string }[];
  years: readonly { id: string; label: string; startDate: string; endDate: string }[];
  defaultYearId: string;
}

export function AdjustBalanceDialog(_props: AdjustBalanceDialogProps): React.JSX.Element {
  throw new Error('not implemented');
}
