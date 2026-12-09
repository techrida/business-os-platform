'use client';

import { AGING_GROUP_BY, type AgingGroupBy, CURRENCIES } from '@bos/contracts';
import { useState } from 'react';

import { DatePicker } from '@/components/ui/date-picker';
import { Select } from '@/components/ui/field';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';

import { GROUP_BY_LABEL } from '../_lib/aging';

export interface AgingFiltersProps {
  groupBy: AgingGroupBy;
  /** The as-of day in the URL, or '' for today. */
  asOf: string;
  /** Latest day the picker offers: the Kathmandu today. */
  maxAsOf: string;
  customer: string;
  currency: string;
  /** null when the customers could not be read: the customer filter is then left out. */
  customerOptions: readonly { value: string; label: string }[] | null;
}

/** The grouping follows the URL (back/forward) without waiting for the server to repaint. */
function GroupBy({ groupBy }: { groupBy: AgingGroupBy }) {
  const { setParam } = useFilterNavigation();
  const [value, setValue] = useState(groupBy);
  const [seen, setSeen] = useState(groupBy);
  if (seen !== groupBy) {
    setSeen(groupBy);
    setValue(groupBy);
  }
  return (
    <Select
      name="groupBy"
      aria-label="Group by"
      value={value}
      onChange={(event) => {
        const next = event.target.value as AgingGroupBy;
        setValue(next);
        // The default stays out of the URL.
        setParam('groupBy', next === 'customer' ? undefined : next);
      }}
    >
      {AGING_GROUP_BY.map((g) => (
        <option key={g} value={g}>
          {GROUP_BY_LABEL[g]}
        </option>
      ))}
    </Select>
  );
}

/** The as-of day. Follows the URL when it changes under it (back/forward, Clear filters). */
function AsOfDay({ value, max }: { value: string; max: string }) {
  const { setParam } = useFilterNavigation();
  const [day, setDay] = useState(value);
  const [seen, setSeen] = useState(value);
  // The last day sent to the URL: a change back to the server's value must still navigate while an
  // earlier request is in flight.
  const [requested, setRequested] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDay(value);
    setRequested(value);
  }
  return (
    <DatePicker
      name="asOf"
      aria-label="As of"
      // A filter bar holds a row of controls; a line under one would push it out of line.
      showBs={false}
      value={day}
      max={max}
      onChange={(next) => {
        setDay(next);
        // '' is a cleared date (today); a half-typed one never reaches here.
        if (next !== requested) {
          setRequested(next);
          setParam('asOf', next || undefined);
        }
      }}
    />
  );
}

function Controls({
  groupBy,
  asOf,
  maxAsOf,
  customer,
  currency,
  customerOptions,
}: AgingFiltersProps) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <GroupBy groupBy={groupBy} />
      <AsOfDay value={asOf} max={maxAsOf} />
      {customerOptions !== null && (
        <Select
          name="customer"
          aria-label="Customer"
          value={customer}
          onChange={(event) => setParam('customer', event.target.value || undefined)}
        >
          <option value="">All customers</option>
          {customerOptions.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </Select>
      )}
      <Select
        name="currency"
        aria-label="Currency"
        value={currency}
        onChange={(event) => setParam('currency', event.target.value || undefined)}
      >
        <option value="">All currencies</option>
        {CURRENCIES.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </Select>
    </>
  );
}

/**
 * Instant filters for the aging: the URL is the state, so there is no Apply button. Each control has a `name`, so the
 * form works without JavaScript. `customerOptions` is null when the customers could not be read.
 */
export function AgingFilters(props: AgingFiltersProps): React.JSX.Element {
  return (
    <FilterBar search={{ label: 'Search aging', placeholder: 'Search customer or project' }}>
      <Controls {...props} />
    </FilterBar>
  );
}
