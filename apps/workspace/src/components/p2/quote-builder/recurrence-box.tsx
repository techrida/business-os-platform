'use client';

// The recurrence box of a recurring quotation (P7 C21): how often the customer is billed, from when, for how
// many periods and what happens at the end. The amount per period is before VAT; its total is shown under the box.
import { Dec, formatMoney } from '@bos/locale';

import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';
import { useNumberSystems } from '@/components/ui/number-system-context';

import type { BuilderRecurrence, Currency } from './model';
import styles from './quote-builder.module.css';

const FREQUENCY_OPTIONS = [
  { value: 'monthly', label: 'Month' },
  { value: 'quarterly', label: 'Quarter' },
  { value: 'half_yearly', label: 'Half year' },
  { value: 'yearly', label: 'Year' },
] as const;
const CALENDAR_OPTIONS = [
  { value: 'bs', label: 'BS' },
  { value: 'ad', label: 'AD' },
] as const;
const TIMING_OPTIONS = [
  { value: 'advance', label: 'In advance' },
  { value: 'arrears', label: 'In arrears' },
] as const;
const END_OPTIONS = [
  { value: 'none', label: 'Do nothing' },
  { value: 'notify', label: 'Remind us' },
  { value: 'extend', label: 'Renew' },
] as const;

/** Whole digits only: the periods and the notice days are typed as text and converted when the quotation is saved. */
const digits = (text: string): string => text.replace(/\D/g, '');

export function RecurrenceBox({
  value,
  disabled,
  currency,
  onChange,
}: {
  value: BuilderRecurrence;
  disabled: boolean;
  currency: Currency;
  onChange: (value: BuilderRecurrence) => void;
}) {
  const numberSystems = useNumberSystems();
  const periods = Number(value.termPeriods);
  const total =
    value.periodAmount === '' || !Number.isInteger(periods) || periods < 1
      ? null
      : new Dec(value.periodAmount).times(periods).toFixed(2);
  const patch = (change: Partial<BuilderRecurrence>) => onChange({ ...value, ...change });

  return (
    <div className={styles.sectionBody}>
      <div className={styles.grid2}>
        <Field label="Every">
          {(control) => (
            <Select
              {...control}
              name="recurrenceFrequency"
              value={value.frequency}
              disabled={disabled}
              onChange={(e) =>
                patch({ frequency: e.target.value as BuilderRecurrence['frequency'] })
              }
            >
              {FREQUENCY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Calendar">
          {(control) => (
            <Select
              {...control}
              name="recurrenceCalendar"
              value={value.calendar}
              disabled={disabled}
              onChange={(e) => patch({ calendar: e.target.value as BuilderRecurrence['calendar'] })}
            >
              {CALENDAR_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Bill">
          {(control) => (
            <Select
              {...control}
              name="recurrenceBillTiming"
              value={value.billTiming}
              disabled={disabled}
              onChange={(e) =>
                patch({ billTiming: e.target.value as BuilderRecurrence['billTiming'] })
              }
            >
              {TIMING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Amount per period">
          {(control) => (
            <MoneyInput
              {...control}
              currency={currency}
              disabled={disabled}
              value={value.periodAmount}
              onValueChange={(periodAmount) => patch({ periodAmount })}
            />
          )}
        </Field>
        <Field label="Number of periods">
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              maxLength={2}
              disabled={disabled}
              value={value.termPeriods}
              onChange={(e) => patch({ termPeriods: digits(e.target.value) })}
            />
          )}
        </Field>
        <Field label="First period starts">
          {(control) => (
            <DatePicker
              {...control}
              disabled={disabled}
              value={value.firstPeriodStart}
              onChange={(firstPeriodStart) => patch({ firstPeriodStart })}
            />
          )}
        </Field>
        <Field label="At the end">
          {(control) => (
            <Select
              {...control}
              name="recurrenceRenewalMode"
              value={value.renewalMode}
              disabled={disabled}
              onChange={(e) =>
                patch({ renewalMode: e.target.value as BuilderRecurrence['renewalMode'] })
              }
            >
              {END_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <p className={styles.muted}>
        Total before VAT:{' '}
        {total === null ? 'not set yet' : formatMoney(total, currency, { numberSystems })}
      </p>
    </div>
  );
}
