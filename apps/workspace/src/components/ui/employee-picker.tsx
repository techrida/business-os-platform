'use client';

import type { ComboboxOption } from './combobox-model';

/**
 * The one control for choosing an employee record (`employees.id`, which may have no login). A search-in-the-input
 * combobox like MemberPicker: the chosen employee reads as name, then number and position (muted). A plain `Select`
 * or raw `Combobox` posting an employee id is refused by `member-picker-guard.test.ts`.
 */

export interface EmployeeOption {
  id: string;
  name: string;
  employeeNo: string;
  positionTitle?: string | null;
  disabled?: boolean;
  disabledReason?: string;
}

export interface EmployeePickerProps {
  label?: string;
  labelledBy?: string | undefined;
  describedBy?: string | undefined;
  name?: string;
  employees: readonly EmployeeOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (employeeId: string) => void;
  current?: { id: string; name: string; employeeNo?: string | null } | undefined;
  placeholder?: string;
  emptyText?: string;
  noMatchText?: string;
  required?: boolean;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
}

export function employeeComboboxOptions(employees: readonly EmployeeOption[]): ComboboxOption[] {
  throw new Error('not implemented');
}

export function EmployeePicker(props: EmployeePickerProps): React.JSX.Element {
  throw new Error('not implemented');
}
