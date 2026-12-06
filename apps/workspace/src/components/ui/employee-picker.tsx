'use client';

import { useMemo, useState } from 'react';

import { Combobox } from './combobox';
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

/** One option per employee: the name, then the number and position (muted); the number also finds them. */
export function employeeComboboxOptions(employees: readonly EmployeeOption[]): ComboboxOption[] {
  return employees.map((e) => ({
    id: e.id,
    label: e.name,
    // A reader without employee.read gets an empty number (PPL-L34): show only what is there.
    description: [e.employeeNo, e.positionTitle].filter(Boolean).join(' · ') || undefined,
    searchText: e.employeeNo,
    ...(e.disabled === undefined ? {} : { disabled: e.disabled }),
    ...(e.disabledReason === undefined ? {} : { disabledReason: e.disabledReason }),
  }));
}

export function EmployeePicker({
  label,
  labelledBy,
  describedBy,
  name,
  employees,
  value,
  defaultValue = '',
  onChange,
  current,
  placeholder = 'Search by name or number',
  emptyText = 'No employees yet.',
  noMatchText = 'No employee matches.',
  required,
  invalid,
  disabled,
  className,
}: EmployeePickerProps): React.JSX.Element {
  const [ownValue, setOwnValue] = useState(defaultValue);
  const [open, setOpen] = useState(false);
  const chosen = value ?? ownValue;
  const options = useMemo(() => {
    const listed = employeeComboboxOptions(employees);
    if (current === undefined || employees.some((e) => e.id === current.id)) return listed;
    // Kept so the saved employee still reads by name; disabled so it is not offered as a new choice.
    return [
      {
        id: current.id,
        label: current.name,
        description: current.employeeNo || undefined,
        disabled: true,
        disabledReason: 'Cannot be chosen again',
      },
      ...listed,
    ];
  }, [employees, current]);
  return (
    <Combobox
      {...(label === undefined ? {} : { label })}
      {...(labelledBy === undefined ? {} : { labelledBy })}
      describedBy={describedBy}
      options={options}
      value={chosen}
      onChange={(id) => {
        setOwnValue(id);
        onChange?.(id);
      }}
      open={open}
      onOpenChange={setOpen}
      placeholder={placeholder}
      groupThreshold={Infinity}
      emptyText={emptyText}
      noMatchText={noMatchText}
      showDescriptionWhenClosed
      {...(name === undefined ? {} : { name })}
      {...(required ? { required } : {})}
      {...(invalid ? { invalid } : {})}
      {...(disabled ? { disabled } : {})}
      {...(className ? { className } : {})}
    />
  );
}
