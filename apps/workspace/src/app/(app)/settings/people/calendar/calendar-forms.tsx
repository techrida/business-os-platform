'use client';

import { BS_MONTH_NAMES_EN, bsToAd, daysInBsMonth } from '@bos/locale';
import { useActionState, useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox, Radio, RadioGroup } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';

import styles from '../../_components/settings.module.css';
import { IDLE, type ActionState } from '../../action-state';
import { FormStatus } from '../../ui';
import {
  createHolidayAction,
  deleteHolidayAction,
  publishHolidayYearAction,
  saveWeekendRuleAction,
} from './actions';
import local from './calendar.module.css';

/** Sunday first, as the month grid draws the week. */
const WEEK: readonly { iso: number; name: string }[] = [
  { iso: 7, name: 'Sunday' },
  { iso: 1, name: 'Monday' },
  { iso: 2, name: 'Tuesday' },
  { iso: 3, name: 'Wednesday' },
  { iso: 4, name: 'Thursday' },
  { iso: 5, name: 'Friday' },
  { iso: 6, name: 'Saturday' },
];

/**
 * The one Idempotency-Key a form submits (company-accounts/use-form-key.ts): the same across clicks and failed saves,
 * replaced after a save succeeds, changed while rendering when the action's answer changes, never in an effect.
 */
function useFormKey(initial: string, state: ActionState): string {
  const [key, setKey] = useState(initial);
  const [handled, setHandled] = useState(state);
  if (handled !== state) {
    setHandled(state);
    if (state.status === 'ok') setKey(crypto.randomUUID());
  }
  return key;
}

function Choice({ value, label }: { value: string; label: string }) {
  return (
    <label className={local.choice}>
      <Radio value={value} />
      {label}
    </label>
  );
}

export function WeekendForm({
  weekendDays,
  halfDays,
  defaultFrom,
}: {
  weekendDays: readonly number[];
  halfDays: readonly number[];
  defaultFrom: string;
}): React.JSX.Element {
  const [state, formAction, pending] = useActionState(saveWeekendRuleAction, IDLE);
  const errors = state.fieldErrors ?? {};
  const choiceOf = (iso: number) =>
    weekendDays.includes(iso) ? 'weekend' : halfDays.includes(iso) ? 'half' : 'work';
  return (
    <form aria-label="Weekend days" action={formAction} className={styles.form}>
      {WEEK.map(({ iso, name }) => (
        <div key={iso} className={local.weekRow}>
          <span>{name}</span>
          <RadioGroup
            name={`day${iso}`}
            aria-label={name}
            defaultValue={choiceOf(iso)}
            className={local.choices}
          >
            <Choice value="work" label="Working day" />
            <Choice value="weekend" label="Weekend" />
            <Choice value="half" label="Half day" />
          </RadioGroup>
        </div>
      ))}
      <Field label="Starts on" error={errors.effectiveFrom}>
        {(control) => (
          <Input
            type="date"
            name="effectiveFrom"
            defaultValue={defaultFrom}
            required
            {...control}
          />
        )}
      </Field>
      <div className={styles.actions}>
        <Button type="submit" disabled={pending}>
          Save
        </Button>
        <div className={styles.status}>
          <FormStatus state={state} pending={pending} />
        </div>
      </div>
    </form>
  );
}

export function AddHolidayForm({
  bsYear,
  idempotencyKey,
}: {
  bsYear: number;
  idempotencyKey: string;
}): React.JSX.Element {
  const [state, formAction, pending] = useActionState(createHolidayAction, IDLE);
  const key = useFormKey(idempotencyKey, state);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const errors = state.fieldErrors ?? {};
  const [month, setMonth] = useState(Number(kept.bsMonth ?? 1) || 1);
  const [day, setDay] = useState(kept.bsDay ?? '');
  let ad: string | null = null;
  if (day !== '') {
    try {
      ad = bsToAd({ year: bsYear, month, day: Number(day) });
    } catch {
      ad = null;
    }
  }
  let maxDay = 32;
  try {
    maxDay = daysInBsMonth(bsYear, month);
  } catch {
    /* Outside the converter's range: keep the widest month. */
  }
  return (
    <form noValidate aria-label="Add a holiday" action={formAction} className={styles.form}>
      <input type="hidden" name="idempotencyKey" value={key} />
      <input type="hidden" name="bsYear" value={bsYear} />
      <div className={styles.formRow}>
        <Field label="Name" error={errors.name}>
          {(control) => (
            <Input
              name="name"
              maxLength={160}
              required
              autoComplete="off"
              defaultValue={kept.name ?? ''}
              {...control}
            />
          )}
        </Field>
        <Field label="Name in Nepali" optional>
          {(control) => (
            <Input name="nameNp" autoComplete="off" defaultValue={kept.nameNp ?? ''} {...control} />
          )}
        </Field>
      </div>
      <div className={styles.formRow}>
        <Field label="BS month">
          {(control) => (
            <Select
              name="bsMonth"
              value={String(month)}
              onChange={(event) => setMonth(Number(event.target.value))}
              {...control}
            >
              {BS_MONTH_NAMES_EN.map((name, index) => (
                <option key={name} value={index + 1}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="BS day" error={errors.bsDay}>
          {(control) => (
            <Input
              name="bsDay"
              type="number"
              min={1}
              max={maxDay}
              value={day}
              onChange={(event) => setDay(event.target.value)}
              {...control}
            />
          )}
        </Field>
      </div>
      {ad !== null ? <p className={local.ad}>AD {ad}</p> : null}
      <RadioGroup
        name="kind"
        aria-label="Kind"
        defaultValue={kept.kind || 'public'}
        className={local.choices}
      >
        <Choice value="public" label="Public" />
        <Choice value="company" label="Company" />
      </RadioGroup>
      <RadioGroup
        name="audience"
        aria-label="For"
        defaultValue={kept.audience || 'all'}
        className={local.choices}
      >
        <Choice value="all" label="Everyone" />
        <Choice value="female" label="Women" />
        <Choice value="male" label="Men" />
      </RadioGroup>
      <label className={local.choice}>
        <Checkbox name="halfDay" defaultChecked={kept.halfDay === 'on'} />
        Half day
      </label>
      <div className={styles.actions}>
        <Button type="submit" disabled={pending}>
          Add holiday
        </Button>
        <div className={styles.status}>
          <FormStatus state={state} pending={pending} />
        </div>
      </div>
    </form>
  );
}

export function DeleteHolidayButton({
  id,
  version,
  name,
}: {
  id: string;
  version: number;
  name: string;
}): React.JSX.Element {
  const [, startTransition] = useTransition();
  return (
    <ConfirmDialog
      trigger={
        <Button type="button" variant="ghost" size="small" aria-label={`Delete ${name}`}>
          Delete
        </Button>
      }
      title="Delete this holiday?"
      description={`${name} will no longer count as a holiday.`}
      confirmLabel="Delete"
      destructive
      onConfirm={() =>
        new Promise<boolean>((resolve) => {
          startTransition(async () => {
            const result = await deleteHolidayAction(id, version);
            if (result.status === 'error') toast.error(result.message);
            else toast.success(result.message);
            resolve(result.status !== 'error');
          });
        })
      }
    />
  );
}

export function PublishYearButton({
  bsYear,
  published,
  count,
}: {
  bsYear: number;
  published: boolean;
  count: number;
}): React.JSX.Element {
  const [, startTransition] = useTransition();
  if (count === 0) {
    // Button has no disabledReason; the Tooltip keeps the reason reachable, as Checkbox and Radio do.
    return (
      <Tooltip content="Add the year's holidays first">
        <Button type="button" aria-disabled onClick={(event) => event.preventDefault()}>
          Publish year
        </Button>
      </Tooltip>
    );
  }
  return (
    <ConfirmDialog
      trigger={<Button type="button">Publish year</Button>}
      title={`Publish the holidays of ${bsYear}?`}
      description={
        published
          ? 'Leave and attendance counts that use this year will be checked again.'
          : 'Leave counts stop showing "calendar not published" for this year.'
      }
      confirmLabel="Publish"
      onConfirm={() =>
        new Promise<boolean>((resolve) => {
          startTransition(async () => {
            const result = await publishHolidayYearAction(bsYear);
            if (result.status === 'error') toast.error(result.message);
            else toast.success(result.message);
            resolve(result.status !== 'error');
          });
        })
      }
    />
  );
}
