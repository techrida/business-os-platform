'use client';

import type { ShiftDto } from '@bos/contracts';
import { useActionState, useEffect, useState } from 'react';

import {
  createShiftAction,
  retireShiftAction,
  updateShiftAction,
} from '@/app/(app)/settings/people/shifts/actions';
import { IDLE, type ActionState } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';
import { toast } from '@/components/ui/toast';

import styles from './shifts.module.css';

export const SHIFT_FORM_ID = 'shift-form';

export interface ShiftFormProps {
  shift?: ShiftDto | undefined;
  onDone?: (() => void) | undefined;
}

type MinuteName =
  | 'breakMinutes'
  | 'graceInMinutes'
  | 'graceOutMinutes'
  | 'fullDayMinutes'
  | 'halfDayMinutes'
  | 'overtimeAfterMinutes';

const TIME_PATTERN = '([01][0-9]|2[0-3]):[0-5][0-9]';

export function ShiftForm({ shift, onDone }: ShiftFormProps): React.JSX.Element {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    shift ? updateShiftAction : createShiftAction,
    IDLE,
  );
  useEffect(() => {
    if (state.status === 'ok') onDone?.();
  }, [state, onDone]);

  const errors = state.fieldErrors ?? {};
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const text = (name: string, own: string | undefined, fallback: string): string =>
    kept[name] ?? own ?? fallback;
  const minutes = (name: MinuteName, fallback: string): string =>
    kept[name] ??
    (shift?.[name] === undefined || shift[name] === null ? undefined : String(shift[name])) ??
    fallback;

  const minuteField = (
    name: MinuteName,
    label: string,
    fallback: string,
    options: { required?: boolean; optional?: boolean; hint?: string; badge?: boolean } = {},
  ) => (
    <Field
      label={
        options.badge ? (
          <span className={styles.labelRow}>
            {label}
            <Badge tone="warning">Default, please confirm</Badge>
          </span>
        ) : (
          label
        )
      }
      error={errors[name]}
      {...(options.optional ? { optional: true } : {})}
      {...(options.hint ? { hint: options.hint } : {})}
    >
      {(control) => (
        <DecimalInput
          {...control}
          name={name}
          intDigits={4}
          scale={0}
          min="0"
          max="1440"
          defaultValue={minutes(name, fallback)}
          {...(options.required ? { required: true } : {})}
        />
      )}
    </Field>
  );

  return (
    <form
      id={SHIFT_FORM_ID}
      aria-label={shift ? `Edit ${shift.name}` : 'New shift'}
      action={formAction}
      noValidate
    >
      {shift ? (
        <>
          <input type="hidden" name="id" value={shift.id} />
          <input type="hidden" name="expectedVersion" value={shift.version} />
        </>
      ) : null}
      <Field label="Name" error={errors.name}>
        {(control) => (
          <Input
            {...control}
            name="name"
            maxLength={120}
            required
            autoComplete="off"
            defaultValue={text('name', shift?.name, '')}
          />
        )}
      </Field>
      <Field label="Starts at" hint="24-hour clock, Kathmandu time." error={errors.startTime}>
        {(control) => (
          <Input
            {...control}
            name="startTime"
            inputMode="numeric"
            pattern={TIME_PATTERN}
            placeholder="09:00"
            required
            defaultValue={text('startTime', shift?.startTime, '')}
          />
        )}
      </Field>
      <Field
        label="Ends at"
        hint="An end before the start means the shift ends the next day."
        error={errors.endTime}
      >
        {(control) => (
          <Input
            {...control}
            name="endTime"
            inputMode="numeric"
            pattern={TIME_PATTERN}
            placeholder="17:00"
            required
            defaultValue={text('endTime', shift?.endTime, '')}
          />
        )}
      </Field>
      {minuteField('breakMinutes', 'Break (minutes)', '0')}
      {minuteField('graceInMinutes', 'Grace for coming in late (minutes)', '0')}
      {minuteField('graceOutMinutes', 'Grace for leaving early (minutes)', '0')}
      {minuteField('fullDayMinutes', 'Full day (minutes)', '480', {
        required: true,
        hint: '480 minutes is the current 8-hour workday.',
        badge: shift === undefined,
      })}
      {minuteField('halfDayMinutes', 'Half day (minutes)', '240', { required: true })}
      {minuteField('overtimeAfterMinutes', 'Overtime after (minutes)', '', {
        optional: true,
        hint: 'Leave empty to count no overtime.',
      })}
      <FormStatus state={state} pending={pending} />
    </form>
  );
}

export function AddShiftButton(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>Add shift</Button>}
      title="New shift"
      footer={
        <Button type="submit" form={SHIFT_FORM_ID}>
          Save
        </Button>
      }
    >
      <ShiftForm
        onDone={() => {
          setOpen(false);
          toast.success('Shift saved.');
        }}
      />
    </Dialog>
  );
}

export function EditShiftButton({ shift }: { shift: ShiftDto }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" aria-label={`Edit ${shift.name}`}>
          Edit
        </Button>
      }
      title={`Edit ${shift.name}`}
      footer={
        <Button type="submit" form={SHIFT_FORM_ID}>
          Save
        </Button>
      }
    >
      <ShiftForm
        shift={shift}
        onDone={() => {
          setOpen(false);
          toast.success('Shift saved.');
        }}
      />
    </Dialog>
  );
}

export function RetireShiftButton({ shift }: { shift: ShiftDto }): React.JSX.Element {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="ghost" aria-label={`Retire ${shift.name}`}>
          Retire
        </Button>
      }
      title="Retire this shift?"
      description={`${shift.name} can no longer be assigned. Days already worked keep it.`}
      confirmLabel="Retire"
      destructive
      onConfirm={async () => {
        const state = await retireShiftAction(shift.id, shift.version);
        if (state.status === 'ok') {
          toast.success(state.message);
          return undefined;
        }
        toast.error(state.message);
        return false;
      }}
    />
  );
}
