'use client';

import { ReportDayFilter, ReportMultiFilter } from '@/components/supply/report-filters';
import { Field } from '@/components/ui/field';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import type { MultiSelectOption } from '@/components/ui/multi-select';
import { Select } from '@/components/ui/select';
import type { ComboboxOption } from '@/components/ui/combobox-model';

import { PickExisting } from '../../pick-existing';
import { searchApprovedVendors } from '../../vendor-searcher';

type Option = { value: string; label: string };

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
      <ReportDayFilter name="from" label="From" value={props.from} max={props.to} />
      <ReportDayFilter name="to" label="To" value={props.to} min={props.from} />
      {props.vendorOptions === null ? null : (
        <VendorFilter value={props.vendorId} options={props.vendorOptions} />
      )}
      {props.projectOptions === null ? null : (
        <ProjectFilter value={props.projectId} options={props.projectOptions} />
      )}
      {props.statusOptions.length === 0 ? null : (
        <ReportMultiFilter
          name="status"
          label="Status"
          allLabel="All statuses"
          pluralLabel="statuses"
          value={props.status}
          options={props.statusOptions}
        />
      )}
    </FilterBar>
  );
}
