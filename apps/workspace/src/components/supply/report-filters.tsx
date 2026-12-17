'use client';

import { useState } from 'react';

import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect, type MultiSelectOption } from '@/components/ui/multi-select';

/** One date-filter control synced to the URL. Follows the URL when it changes under it (back/forward, Clear filters). */
export function ReportDayFilter({
  name,
  label,
  value,
  min,
  max,
}: {
  name: string;
  label: string;
  value: string | undefined;
  min?: string | undefined;
  max?: string | undefined;
}) {
  const { setParam } = useFilterNavigation();
  const current = value ?? '';
  const [day, setDay] = useState(current);
  const [seen, setSeen] = useState(current);
  // The last day sent to the URL: a change back to the server's value must still navigate while an
  // earlier request is in flight.
  const [requested, setRequested] = useState(current);
  if (seen !== current) {
    setSeen(current);
    setDay(current);
    setRequested(current);
  }
  return (
    <Field label={label}>
      {(control) => (
        <DatePicker
          {...control}
          name={name}
          showBs={false}
          value={day}
          min={min}
          max={max}
          onChange={(next) => {
            setDay(next);
            if (next !== requested) {
              setRequested(next);
              setParam(name, next || undefined);
            }
          }}
        />
      )}
    </Field>
  );
}

export function ReportMultiFilter({
  name,
  label,
  allLabel,
  pluralLabel,
  value,
  options,
}: {
  name: string;
  label: string;
  allLabel: string;
  pluralLabel: string;
  value: readonly string[];
  options: readonly MultiSelectOption[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name={name}
      label={label}
      options={options}
      value={value}
      onChange={(values) => setParam(name, values)}
      allLabel={allLabel}
      pluralLabel={pluralLabel}
    />
  );
}
