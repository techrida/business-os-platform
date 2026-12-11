'use client';

import { CURRENCIES } from '@bos/contracts/constants';

import { DatePicker } from '@/components/ui/date-picker';
import { Field, Select } from '@/components/ui/field';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';

interface Props {
  dates: readonly { name: string; label: string; value: string }[];
  currency?: string | undefined;
  vendorId?: string | undefined;
  projectId?: string | undefined;
  vendors?: readonly { id: string; name: string }[] | undefined;
  projects?: readonly { id: string; name: string }[] | undefined;
  preserve?: Record<string, string | undefined> | undefined;
}
function Controls({ dates, currency, vendorId, projectId, vendors, projects }: Props) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      {dates.map((d) => (
        <Field key={`${d.name}:${d.value}`} label={d.label}>
          {(control) => (
            <DatePicker
              {...control}
              name={d.name}
              defaultValue={d.value}
              showBs={false}
              onChange={(v) => setParam(d.name, v || undefined)}
            />
          )}
        </Field>
      ))}
      {currency !== undefined ? (
        <Field label="Currency">
          {(control) => (
            <Select
              {...control}
              name="currency"
              value={currency}
              onChange={(e) => setParam('currency', e.target.value || undefined)}
            >
              <option value="">All currencies</option>
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      {vendors !== undefined ? (
        <Field label="Vendor">
          {(control) => (
            <Select
              {...control}
              name="vendorId"
              value={vendorId ?? ''}
              onChange={(e) => setParam('vendorId', e.target.value || undefined)}
            >
              <option value="">All vendors</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      {projects && projects.length > 0 ? (
        <Field label="Project">
          {(control) => (
            <Select
              {...control}
              name="projectId"
              value={projectId ?? ''}
              onChange={(e) => setParam('projectId', e.target.value || undefined)}
            >
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
    </>
  );
}
/** Shared URL-backed GET filters; changes apply immediately, Enter remains the no-script fallback. */
export function ReportFilters(props: Props) {
  return (
    <FilterBar {...(props.preserve ? { preserve: props.preserve } : {})}>
      <Controls {...props} />
    </FilterBar>
  );
}
