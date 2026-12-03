'use client';

import {
  CreateEmployeeCostRateBodySchema,
  EndEmployeeCostRateBodySchema,
  WorkdayHoursSchema,
  entryHours,
  rateInForce,
  type Currency,
  type EmployeeCostRateDto,
  type WorkdaySettingsDto,
} from '@bos/contracts';
import { groupDigits, type NumberSystems } from '@bos/locale';
import { useRouter } from 'next/navigation';
import { useId, useState, useTransition, type FormEvent } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Select, Textarea } from '@/components/ui/field';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { DecimalInput } from '@/components/ui/number-input';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { CURRENCY_NAME } from '@/lib/enabled-currencies';

import { addRateAction, endRateAction, saveWorkdayAction } from './actions';
import styles from './cost-rates.module.css';
import { RateInput } from './rate-input';

export function WorkdayCard({
  workday,
  canWrite,
}: {
  workday: WorkdaySettingsDto;
  canWrite: boolean;
}) {
  const [hours, setHours] = useState(Number(workday.workdayHours).toFixed(2));
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();
  const parsed = WorkdayHoursSchema.safeParse(hours);
  const dirty = Number(hours) !== Number(workday.workdayHours);
  const half = entryHours('half_day', '1', parsed.success ? parsed.data : workday.workdayHours);
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!parsed.success) {
      setError('Enter hours above 0 and at most 24, with up to 2 decimals.');
      return;
    }
    startTransition(async () => {
      const result = await saveWorkdayAction({
        workdayHours: parsed.data,
        expectedVersion: workday.version,
      });
      if (result.status === 'ok') {
        setError('');
        toast.success(result.message);
      } else setError(result.message);
    });
  }
  return (
    <Panel
      title="Working day"
      description="The length of a full working day for time entries. 8.00 h by default."
    >
      {canWrite ? (
        <form className={styles.workday} noValidate onSubmit={save}>
          <Field label="Workday hours" hint={`a half day is ${half} h`} error={error || undefined}>
            {(control) => (
              <DecimalInput
                {...control}
                intDigits={2}
                scale={2}
                required
                min="0.01"
                max="24"
                value={hours}
                onValueChange={(next) => {
                  setHours(next);
                  setError('');
                }}
              />
            )}
          </Field>
          <div className={styles.actions}>
            <Button type="submit" disabled={pending || !dirty}>
              Save workday
            </Button>
          </div>
        </form>
      ) : (
        <>
          <p>{hours} h</p>
          <p className={styles.muted}>a half day is {half} h</p>
        </>
      )}
    </Panel>
  );
}

export function PersonFilter({
  people,
  userId,
  current,
}: {
  people: MemberOption[];
  userId: string;
  /** The chosen person when the list does not offer them (a hidden user opened by link). */
  current?: { id: string; name: string; role?: string | null } | undefined;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className={styles.picker}>
      <Field label="Person">
        {(control) => (
          <MemberPicker
            labelledBy={control['aria-labelledby']}
            describedBy={control['aria-describedby']}
            people={people}
            value={userId}
            current={current}
            disabled={pending}
            onChange={(id) => {
              startTransition(() =>
                router.replace(
                  id
                    ? `/settings/cost-rates?user=${encodeURIComponent(id)}`
                    : '/settings/cost-rates',
                ),
              );
            }}
          />
        )}
      </Field>
    </div>
  );
}

const AMOUNTS = [
  { key: 'hourlyRate', label: 'Hourly cost rate', heading: 'Hourly cost', required: true },
  { key: 'dailyRate', label: 'Daily cost rate', heading: 'Daily cost', required: false },
  {
    key: 'billableHourlyRate',
    label: 'Billable hourly rate',
    heading: 'Billable hourly',
    required: false,
  },
  {
    key: 'billableDailyRate',
    label: 'Billable daily rate',
    heading: 'Billable daily',
    required: false,
  },
] as const;

function formatRate(rate: string, currency: Currency, systems: NumberSystems) {
  const [whole = '0', fraction = ''] = rate.split('.');
  return currency + ' ' + groupDigits(whole, systems[currency]) + '.' + fraction.padEnd(2, '0');
}

export function RateCard({
  person,
  rates,
  today,
  currencies,
  canWrite,
}: {
  person: MemberOption;
  rates: EmployeeCostRateDto[];
  today: string;
  currencies: Currency[];
  canWrite: boolean;
}) {
  const numberSystems = useNumberSystems();
  const current = rateInForce(rates, today);
  return (
    <div className={styles.rates}>
      {canWrite && currencies.length > 0 ? (
        <div className={styles.actions}>
          <AddRateDialog person={person} today={today} currencies={currencies} />
        </div>
      ) : null}
      {rates.length === 0 ? (
        <EmptyState title="No rates yet" headingLevel={3}>
          No cost or billable rates have been recorded for {person.name}.
        </EmptyState>
      ) : (
        <Table
          caption={`Cost rates for ${person.name}`}
          minWidth={0}
          className={styles.table ?? ''}
        >
          <thead>
            <tr>
              <Th>Effective from</Th>
              <Th>Effective to</Th>
              <Th>Currency</Th>
              {AMOUNTS.map(({ key, heading }) => (
                <Th key={key} align="end">
                  {heading}
                </Th>
              ))}
              <Th>Action</Th>
            </tr>
          </thead>
          <tbody>
            {rates.map((rate) => (
              <tr key={rate.id}>
                <Td data-label="Effective from">{rate.effectiveFrom}</Td>
                <Td data-label="Effective to">
                  <span className={styles.rateEnd}>
                    {rate.effectiveTo ?? (current?.id === rate.id ? null : 'Open')}
                    {current?.id === rate.id ? <Badge tone="success">Current</Badge> : null}
                  </span>
                </Td>
                <Td data-label="Currency">{rate.currency}</Td>
                {AMOUNTS.map(({ key, heading }) => (
                  <Td key={key} align="end" data-label={heading}>
                    {rate[key] === null ? '—' : formatRate(rate[key], rate.currency, numberSystems)}
                  </Td>
                ))}
                <Td data-label="Action">
                  {canWrite && rate.effectiveTo === null && rate.effectiveFrom <= today ? (
                    <EndRateDialog key={rate.version} rate={rate} today={today} />
                  ) : (
                    <Tooltip
                      content={
                        !canWrite
                          ? 'You do not have permission to end rates.'
                          : rate.effectiveTo !== null
                            ? 'This rate has already ended.'
                            : 'This rate has not started yet.'
                      }
                    >
                      <span
                        className={styles.unavailable}
                        tabIndex={0}
                        aria-label="Rate action unavailable"
                      >
                        —
                      </span>
                    </Tooltip>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

const text = (data: FormData, name: string) => {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

export function AddRateDialog({
  person,
  today,
  currencies,
}: {
  person: MemberOption;
  today: string;
  currencies: Currency[];
}) {
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [currency, setCurrency] = useState<Currency>(currencies[0] ?? 'NPR');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [pending, startTransition] = useTransition();

  function changeOpen(next: boolean) {
    setOpen(next);
    setErrors({});
    setMessage('');
    if (next) setCurrency(currencies[0] ?? 'NPR');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const parsed = CreateEmployeeCostRateBodySchema.safeParse({
      userId: person.id,
      currency,
      effectiveFrom: text(fields, 'effectiveFrom'),
      hourlyRate: text(fields, 'hourlyRate'),
      dailyRate: text(fields, 'dailyRate') || undefined,
      billableHourlyRate: text(fields, 'billableHourlyRate') || undefined,
      billableDailyRate: text(fields, 'billableDailyRate') || undefined,
      note: text(fields, 'note') || undefined,
    });
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(
          parsed.error.issues.map((issue) => [
            String(issue.path[0]),
            issue.path[0] === 'hourlyRate' ? 'Enter a rate above zero.' : issue.message,
          ]),
        ),
      );
      return;
    }
    setErrors({});
    setMessage('');
    startTransition(async () => {
      const result = await addRateAction(parsed.data);
      if (result.status === 'ok') {
        changeOpen(false);
        toast.success(result.message);
      } else setMessage(result.message);
    });
  }

  return (
    <Dialog
      trigger={<Button>Add rate</Button>}
      title={`Add rate for ${person.name}`}
      description="Adding a rate ends the person's open earlier row the day before the new rate starts."
      open={open}
      onOpenChange={changeOpen}
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <Button variant="secondary" disabled={pending} onClick={() => changeOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={pending}>
            Add rate
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className={styles.form}>
        <div className={styles.formGrid}>
          <Field label="Effective from" error={errors.effectiveFrom}>
            {(control) => (
              <DatePicker {...control} name="effectiveFrom" required defaultValue={today} />
            )}
          </Field>
          <Field label="Currency" error={errors.currency}>
            {(control) => (
              <Select
                {...control}
                value={currency}
                onChange={(event) => setCurrency(event.currentTarget.value as Currency)}
              >
                {currencies.map((code) => (
                  <option key={code} value={code}>
                    {CURRENCY_NAME[code]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {AMOUNTS.map(({ key, label, required }) => (
            <Field key={key} label={label} optional={!required} error={errors[key]}>
              {(control) => (
                <RateInput control={control} name={key} currency={currency} required={required} />
              )}
            </Field>
          ))}
        </div>
        <Field label="Note" optional error={errors.note}>
          {(control) => <Textarea {...control} name="note" maxLength={500} />}
        </Field>
        {message ? (
          <Alert tone="error" role="alert">
            {message}
          </Alert>
        ) : null}
      </form>
    </Dialog>
  );
}

export function EndRateDialog({ rate, today }: { rate: EmployeeCostRateDto; today: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  return (
    <ConfirmDialog
      trigger={
        <Button size="small" variant="secondary">
          End rate
        </Button>
      }
      title="End this rate?"
      description={`The rate that started on ${rate.effectiveFrom} will end today (${today}). Previously recorded costs are not changed.`}
      confirmLabel="End rate"
      destructive
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setReason('');
        setError('');
        setMessage('');
      }}
      onConfirm={async () => {
        const parsed = EndEmployeeCostRateBodySchema.safeParse({
          expectedVersion: rate.version,
          reason,
        });
        if (!parsed.success) {
          setError('Enter a reason for ending the rate.');
          return false;
        }
        const result = await endRateAction(rate.id, parsed.data);
        if (result.status !== 'ok') {
          setMessage(result.message);
          return false;
        }
        toast.success(result.message);
        return true;
      }}
    >
      <Field label="Reason" error={error || undefined}>
        {(control) => (
          <Textarea
            {...control}
            required
            value={reason}
            maxLength={2000}
            onChange={(event) => {
              setReason(event.currentTarget.value);
              setError('');
            }}
          />
        )}
      </Field>
      {message ? (
        <Alert tone="error" role="alert">
          {message}
        </Alert>
      ) : null}
    </ConfirmDialog>
  );
}
