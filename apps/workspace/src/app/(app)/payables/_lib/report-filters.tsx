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
 * One date filter. Keep it mounted by name so server responses update its effective date without
 * replacing the field under the person's cursor. Keep an unfinished draft for its own response;
 * Back/Forward and Clear adopt the server value.
 */
type DateRow = Props['dates'][number];

type DeferredDateRow = { row: DateRow; urlValue: string };

function DateFilter({ row }: { row: DateRow }) {
  const { setParam, pending: navigationPending } = useFilterNavigation();
  const { name, label, value } = row;
  const urlValue = useSearchParams()?.get(name) ?? '';
  const [day, setDay] = useState(value);
  const [seenRow, setSeenRow] = useState(row);
  const [asked, setAsked] = useState(urlValue);
  const [pendingValue, setPendingValue] = useState<string | null>(null);
  const [unfinished, setUnfinished] = useState(false);
  const [deferred, setDeferred] = useState<DeferredDateRow | null>(null);
  if (seenRow !== row) {
    setSeenRow(row);
    if (pendingValue !== null && pendingValue === urlValue) {
      // This server row is the one response to our latest URL value. Use its effective date,
      // except when the person has already started an unfinished edit in the same field.
      if (!unfinished) setDay(value);
      setPendingValue(null);
      setAsked(urlValue);
      setDeferred(null);
    } else if (navigationPending && pendingValue !== null && unfinished) {
      // An older navigation can return while this field has a newer unfinished draft. Wait for
      // the active navigation to settle before deciding whether its response was Back/Forward.
      setDeferred({ row, urlValue });
    } else {
      // Back/Forward and Clear are authoritative, even when a prior request asked for this value.
      setPendingValue(null);
      setAsked(urlValue);
      setDay(value);
      setUnfinished(false);
      setDeferred(null);
    }
  } else if (!navigationPending && deferred !== null) {
    if (urlValue === deferred.urlValue) {
      setPendingValue(null);
      setAsked(urlValue);
      setDay(deferred.row.value);
      setUnfinished(false);
    }
    setDeferred(null);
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
            setUnfinished(next === '');
            if (next !== asked) {
              setAsked(next);
              setPendingValue(next);
              setParam(name, next || undefined);
            } else if (pendingValue === next) {
              // Keep the marker aligned with a newer unfinished draft for the same URL value.
              setPendingValue(next);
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
      {dates.map((date) => (
        <DateFilter key={date.name} row={date} />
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
