'use client';

import { LEAD_SOURCES } from '@bos/contracts';
import { useState } from 'react';

import { sentence } from '@/components/p2/crm/format';
import { DatePicker } from '@/components/ui/date-picker';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MemberPicker } from '@/components/ui/member-picker';
import { Select } from '@/components/ui/select';

/** One end of the date range. Follows the URL when it changes under it (back/forward). */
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
      name={name}
      aria-label={label}
      // A filter bar holds a row of controls; a line under one would push it out of line.
      showBs={false}
      value={day}
      min={min || undefined}
      max={max || undefined}
      onChange={(next) => {
        setDay(next);
        // '' is a cleared date; a half-typed one never reaches here.
        if (next !== requested) {
          setRequested(next);
          setParam(name, next || undefined);
        }
      }}
    />
  );
}

function Controls({
  from,
  to,
  owner,
  source,
  currency,
  owners,
  currencies,
}: {
  from: string;
  to: string;
  owner: string;
  source: string;
  currency: string;
  owners: readonly { value: string; label: string }[];
  currencies: readonly string[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <Day name="from" label="From" value={from} max={to} />
      <Day name="to" label="To" value={to} min={from} />
      {owners.length > 0 ? (
        <MemberPicker
          label="Owner"
          name="owner"
          people={owners.map((o) => ({ id: o.value, name: o.label }))}
          value={owner}
          placeholder="All owners"
          onChange={(id) => setParam('owner', id || undefined)}
        />
      ) : null}
      <Select
        name="source"
        aria-label="Source"
        value={source}
        options={[
          { value: '', label: 'All sources' },
          ...LEAD_SOURCES.map((s) => ({ value: s, label: sentence(s) })),
        ]}
        onChange={(e) => setParam('source', e.target.value || undefined)}
      />
      <Select
        name="currency"
        aria-label="Currency"
        value={currency}
        options={[
          { value: '', label: 'All currencies' },
          ...currencies.map((c) => ({ value: c, label: c })),
        ]}
        onChange={(e) => setParam('currency', e.target.value || undefined)}
      />
    </>
  );
}

/** The dashboard's instant filters; the URL is the state, so there is no Apply button. */
export function ReportFilters({
  pipelineBy,
  quotationsBy,
  expiringWithin,
  ...controls
}: {
  from: string;
  to: string;
  owner: string;
  source: string;
  currency: string;
  owners: readonly { value: string; label: string }[];
  currencies: readonly string[];
  pipelineBy: string;
  quotationsBy: string;
  expiringWithin: string;
}) {
  return (
    <FilterBar preserve={{ pipelineBy, quotationsBy, expiringWithin }}>
      <Controls {...controls} />
    </FilterBar>
  );
}
