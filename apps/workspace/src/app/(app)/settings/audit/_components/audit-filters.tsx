'use client';

// Instant filters for the audit log; the URL is the state, so there is no Apply button. Every change drops the page
// cursor first, or the person would land on an old page of a new filter. Each setParam is its own history entry; with
// no cursor in the URL the first call is a no-op.
import { useState } from 'react';

import { DatePicker } from '@/components/ui/date-picker';
import { Select } from '@/components/ui/field';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';

export interface AuditFilterOption {
  value: string;
  label: string;
}

/** A value that follows the URL when it changes (back/forward, Clear filters) without waiting on the server. */
function useUrlValue(url: string) {
  const [value, setValue] = useState(url);
  const [seen, setSeen] = useState(url);
  if (seen !== url) {
    setSeen(url);
    setValue(url);
  }
  return [value, setValue] as const;
}

/** One end of the date range, as `DueDay` in activities/filters.tsx. */
function Day({
  name,
  label,
  value,
  min,
  max,
}: {
  name: 'from' | 'to';
  label: string;
  value: string;
  min?: string | undefined;
  max?: string | undefined;
}) {
  const { setParam } = useFilterNavigation();
  const [day, setDay] = useUrlValue(value);
  // The last day sent to the URL: a change back to the server's value must still navigate while an earlier
  // request is in flight.
  const [requested, setRequested] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setRequested(value);
  }
  return (
    <DatePicker
      name={name}
      aria-label={label}
      showBs={false}
      value={day}
      min={min || undefined}
      max={max || undefined}
      onChange={(next) => {
        setDay(next);
        if (next !== requested) {
          setRequested(next);
          setParam('cursor', undefined);
          setParam(name, next || undefined);
        }
      }}
    />
  );
}

function Choice({
  name,
  label,
  allLabel,
  value,
  options,
}: {
  name: 'actorId' | 'action' | 'entityType';
  label: string;
  allLabel: string;
  value: string;
  options: readonly AuditFilterOption[];
}) {
  const { setParam } = useFilterNavigation();
  const [current, setCurrent] = useUrlValue(value);
  return (
    <Select
      name={name}
      aria-label={label}
      value={current}
      onChange={(event) => {
        setCurrent(event.target.value);
        setParam('cursor', undefined);
        setParam(name, event.target.value || undefined);
      }}
    >
      <option value="">{allLabel}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
      {value && !options.some((o) => o.value === value) && <option value={value}>{value}</option>}
    </Select>
  );
}

const asOptions = (values: readonly string[]) => values.map((value) => ({ value, label: value }));

export function AuditFilters({
  from,
  to,
  actorId,
  action,
  entityType,
  people,
  actions,
  recordTypes,
}: {
  /** '' when not set. */
  from: string;
  to: string;
  actorId: string;
  action: string;
  entityType: string;
  people: readonly AuditFilterOption[];
  actions: readonly string[];
  recordTypes: readonly string[];
}): React.JSX.Element {
  return (
    <FilterBar>
      <Day name="from" label="Date range from" value={from} max={to} />
      <Day name="to" label="Date range to" value={to} min={from} />
      <Choice
        name="actorId"
        label="Person"
        allLabel="All people"
        value={actorId}
        options={people}
      />
      <Choice
        name="action"
        label="Action"
        allLabel="All actions"
        value={action}
        options={asOptions(actions)}
      />
      <Choice
        name="entityType"
        label="Record type"
        allLabel="All record types"
        value={entityType}
        options={asOptions(recordTypes)}
      />
    </FilterBar>
  );
}
