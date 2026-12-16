'use client';

import type { FiscalYearDto } from '@bos/contracts';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { startTransition, useCallback, useMemo, useState } from 'react';

import { DatePicker } from './date-picker';
import { Field } from './field';
import styles from './period-picker.module.css';
import { Select, type SelectOption } from './select';

export type PeriodPickerValue =
  { kind: 'period'; periodId: string } | { kind: 'range'; from: string; to: string };

interface PeriodPickerBaseProps {
  fiscalYears: readonly FiscalYearDto[];
  param?: string;
  allowRange?: boolean;
  label?: string;
}

export type PeriodPickerProps = PeriodPickerBaseProps &
  (
    | {
        allowEmpty: true;
        value: PeriodPickerValue | null;
        onChange?: (value: PeriodPickerValue | null) => void;
      }
    | {
        allowEmpty?: false;
        value: PeriodPickerValue;
        onChange?: (value: PeriodPickerValue) => void;
      }
  );

const CUSTOM_RANGE = '__custom_range__';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RANGE = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;

function isValidIsoDate(value: string): boolean {
  const parts = value.split('-').map(Number);
  if (parts.length !== 3) return false;
  const [y, m, d] = parts;
  if (!y || !m || !d) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

/** Reads the URL form `<periodId>` or `<from>..<to>`; null for anything else. */
export function parsePeriodParam(raw: string | null | undefined): PeriodPickerValue | null {
  if (!raw) return null;
  if (GUID.test(raw)) return { kind: 'period', periodId: raw };
  const match = DATE_RANGE.exec(raw);
  if (!match) return null;
  const from = match[1]!;
  const to = match[2]!;
  if (!isValidIsoDate(from) || !isValidIsoDate(to) || from > to) return null;
  return { kind: 'range', from, to };
}

/** The URL form of a value. */
export function periodParamOf(value: PeriodPickerValue): string {
  return value.kind === 'period' ? value.periodId : `${value.from}..${value.to}`;
}

export function PeriodPicker(props: PeriodPickerProps) {
  const { fiscalYears, value, param, allowRange = false, label = 'Period' } = props;
  const allowEmpty = props.allowEmpty === true;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [selectingCustom, setSelectingCustom] = useState(value?.kind === 'range');
  const [seenValue, setSeenValue] = useState(value);
  const [from, setFrom] = useState(value?.kind === 'range' ? value.from : '');
  const [to, setTo] = useState(value?.kind === 'range' ? value.to : '');

  if (seenValue !== value) {
    setSeenValue(value);
    if (value?.kind === 'range') {
      setSelectingCustom(true);
      setFrom(value.from);
      setTo(value.to);
    } else {
      setSelectingCustom(false);
      setFrom('');
      setTo('');
    }
  }

  const options = useMemo<SelectOption[]>(() => {
    if (fiscalYears.length === 0) {
      if (allowEmpty) return [{ value: '', label: 'No comparison' }];
      return [{ value: '', label: 'No periods yet' }];
    }
    const yearsNewestFirst = [...fiscalYears].sort((a, b) =>
      b.startDate.localeCompare(a.startDate),
    );
    const items: SelectOption[] = allowEmpty ? [{ value: '', label: 'No comparison' }] : [];
    for (const fy of yearsNewestFirst) {
      const periods = [...fy.periods].sort((a, b) => a.periodNo - b.periodNo);
      for (const p of periods) {
        items.push({ value: p.id, label: `${p.name} (${p.startDate} to ${p.endDate})` });
      }
    }
    if (allowRange) {
      items.push({ value: CUSTOM_RANGE, label: 'Custom range', separatorBefore: true });
    }
    return items;
  }, [fiscalYears, allowRange, allowEmpty]);

  const emit = useCallback(
    (next: PeriodPickerValue | null) => {
      if (next === null) {
        if (props.allowEmpty !== true) return;
        props.onChange?.(null);
      } else {
        props.onChange?.(next);
      }
      if (!param) return;
      const params = new URLSearchParams(searchParams.toString());
      params.set(param, next === null ? '' : periodParamOf(next));
      const query = params.toString();
      const href = query ? `${pathname}?${query}` : pathname;
      startTransition(() => {
        router.push(href, { scroll: false });
      });
    },
    [props, param, pathname, router, searchParams],
  );

  const handleSelectChange = (nextValue: string) => {
    if (nextValue === CUSTOM_RANGE) {
      setSelectingCustom(true);
      if (value?.kind === 'range') {
        setFrom(value.from);
        setTo(value.to);
      } else {
        setFrom('');
        setTo('');
      }
      return;
    }
    if (!nextValue) {
      if (allowEmpty) {
        setSelectingCustom(false);
        setFrom('');
        setTo('');
        emit(null);
      }
      return;
    }
    setSelectingCustom(false);
    emit({ kind: 'period', periodId: nextValue });
  };

  const handleRangeChange = (nextFrom: string, nextTo: string) => {
    setFrom(nextFrom);
    setTo(nextTo);
    if (nextFrom && nextTo && nextFrom <= nextTo) {
      emit({ kind: 'range', from: nextFrom, to: nextTo });
    }
  };

  const hasYears = fiscalYears.length > 0;
  const showRange = hasYears && allowRange && (selectingCustom || value?.kind === 'range');
  const selectValue = !hasYears
    ? ''
    : showRange
      ? CUSTOM_RANGE
      : value?.kind === 'period'
        ? value.periodId
        : value?.kind === 'range'
          ? CUSTOM_RANGE
          : '';

  return (
    <div className={styles.root}>
      <Field label={label}>
        {(props) => (
          <Select
            {...props}
            disabled={!hasYears && !allowEmpty}
            value={selectValue}
            onChange={(event) => handleSelectChange(event.target.value)}
            options={options}
          />
        )}
      </Field>
      {showRange ? (
        <div className={styles.range}>
          <Field label="From">
            {(props) => (
              <DatePicker
                {...props}
                value={from}
                showBs={false}
                onChange={(nextFrom) => handleRangeChange(nextFrom, to)}
              />
            )}
          </Field>
          <Field label="To">
            {(props) => (
              <DatePicker
                {...props}
                value={to}
                showBs={false}
                onChange={(nextTo) => handleRangeChange(from, nextTo)}
              />
            )}
          </Field>
        </div>
      ) : null}
    </div>
  );
}
