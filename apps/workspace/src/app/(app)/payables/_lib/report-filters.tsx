'use client';

import { CURRENCIES } from '@bos/contracts/constants';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';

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

/**
 * One date filter. The URL stays the source of truth, but the control keeps its own draft, so a
 * server response never remounts the field under a person's cursor. A navigation this control
 * started comes back as an echo of the URL value it sent and leaves the draft alone, including a
 * half-typed date; back/forward or a Clear link changes the URL behind it and reseeds from the
 * server value.
 */
function DateFilter({ name, label, value }: { name: string; label: string; value: string }) {
  const { setParam } = useFilterNavigation();
  const urlValue = useSearchParams()?.get(name) ?? '';
  const [day, setDay] = useState(value);
  const [seen, setSeen] = useState(urlValue);
  // Raw URL values this control asked for, and the newest of them. Asking for a value the URL
  // already holds is no navigation, so it leaves no echo to swallow a later back/forward.
  const [sent, setSent] = useState<string[]>([]);
  const [asked, setAsked] = useState(urlValue);
  if (seen !== urlValue) {
    const index = sent.indexOf(urlValue);
    if (index >= 0) {
      setSent(sent.slice(index + 1));
    } else {
      setSent([]);
      setAsked(urlValue);
      setDay(value);
    }
    setSeen(urlValue);
  }
  return (
    <Field label={label}>
      {(control) => (
        <DatePicker
          {...control}
          name={name}
          showBs={false}
          value={day}
          onChange={(next) => {
            setDay(next);
            if (next !== asked) {
              setAsked(next);
              setSent([...sent, next]);
              setParam(name, next || undefined);
            }
          }}
        />
      )}
    </Field>
  );
}

function Controls({ dates, currency, vendorId, projectId, vendors, projects }: Props) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      {dates.map((d) => (
        <DateFilter key={d.name} name={d.name} label={d.label} value={d.value} />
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
