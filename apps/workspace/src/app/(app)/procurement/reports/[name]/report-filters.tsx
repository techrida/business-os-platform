'use client';

import { useState } from 'react';

import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect, type MultiSelectOption } from '@/components/ui/multi-select';
import { Select } from '@/components/ui/select';
import type { ComboboxOption } from '@/components/ui/combobox-model';

import { PickExisting } from '../../pick-existing';
import { searchApprovedVendors } from '../../vendor-searcher';

type Option = { value: string; label: string };

/** One end of the date range. Follows the URL when it changes under it (back/forward, Clear filters). */
function Day({
  name,
  label,
  value,
  min,
  max,
}: {
  name: 'from' | 'to';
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
          // A filter bar holds a row of controls; a line under one would push it out of line.
          showBs={false}
          value={day}
          min={min}
          max={max}
          onChange={(next) => {
            setDay(next);
            // '' is a cleared date; a half-typed one never reaches here.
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

function VendorFilter({
  value,
  options,
}: {
  value: string | undefined;
  options: readonly ComboboxOption[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <Field label="Vendor">
      {(control) => (
        <PickExisting
          control={control}
          name="vendorId"
          options={options}
          value={value ?? ''}
          onChange={(id) => setParam('vendorId', id || undefined)}
          search={searchApprovedVendors}
          placeholder="Search approved vendors by name or PAN"
          emptyText="Search for an approved vendor."
          noMatchText="No approved vendor matches."
        />
      )}
    </Field>
  );
}

function ProjectFilter({
  value,
  options,
}: {
  value: string | undefined;
  options: readonly Option[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <Field label="Project">
      {(control) => (
        <Select
          {...control}
          name="projectId"
          options={[{ value: '', label: 'All projects' }, ...options]}
          value={value ?? ''}
          onChange={(event) => setParam('projectId', event.target.value || undefined)}
        />
      )}
    </Field>
  );
}

function StatusFilter({
  value,
  options,
}: {
  value: readonly string[];
  options: readonly MultiSelectOption[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name="status"
      label="Status"
      options={options}
      value={value}
      onChange={(values) => setParam('status', values)}
      allLabel="All statuses"
      pluralLabel="statuses"
    />
  );
}

/**
 * The filters of one procurement report: From, To, and the vendor, project and status controls where the report uses
 * them. The URL is the state and every change re-reads the page, so there is no Apply button. Each control is named,
 * so the plain GET form still works without JavaScript. A null option list hides that filter (the list could not be
 * read, or the report does not offer it).
 */
export function ProcurementReportFilters(props: {
  from: string | undefined;
  to: string | undefined;
  vendorId: string | undefined;
  projectId: string | undefined;
  status: readonly string[];
  vendorOptions: readonly ComboboxOption[] | null;
  projectOptions: readonly Option[] | null;
  statusOptions: readonly MultiSelectOption[];
  /** Rows per page, kept when the form submits without JavaScript. */
  rows: string | undefined;
}): React.JSX.Element {
  return (
    <FilterBar preserve={{ rows: props.rows }}>
      <Day name="from" label="From" value={props.from} max={props.to} />
      <Day name="to" label="To" value={props.to} min={props.from} />
      {props.vendorOptions === null ? null : (
        <VendorFilter value={props.vendorId} options={props.vendorOptions} />
      )}
      {props.projectOptions === null ? null : (
        <ProjectFilter value={props.projectId} options={props.projectOptions} />
      )}
      {props.statusOptions.length === 0 ? null : (
        <StatusFilter value={props.status} options={props.statusOptions} />
      )}
    </FilterBar>
  );
}
