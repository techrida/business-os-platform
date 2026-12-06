'use client';

import { EMPLOYMENT_TYPES, type LeaveTypeDto, type LeaveYearBasis } from '@bos/contracts';
import { useActionState, useState, useTransition } from 'react';

import { EMPLOYMENT_TYPE_LABELS } from '@/components/people/labels/people';
import {
  DEFAULT_PLEASE_CONFIRM,
  LEAVE_ACCRUAL_METHOD_LABELS,
  LEAVE_YEAR_BASIS_LABELS,
} from '@/components/people/labels/leave';
import { ActionDialog } from '@/components/people/leave/action-dialog';
import local from '@/components/people/leave/leave.module.css';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';
import { toast } from '@/components/ui/toast';

import styles from '../../_components/settings.module.css';
import { IDLE, type ActionState } from '../../action-state';
import { FormStatus } from '../../ui';
import {
  activateLeaveTypeAction,
  addRuleAction,
  closeLeaveYearAction,
  confirmRuleAction,
  createLeaveTypeAction,
  openLeaveYearAction,
  retireLeaveTypeAction,
  saveYearBasisAction,
  updateLeaveTypeAction,
} from './actions';

// The client forms of Settings > People > Leave types (P7 unit H11).

const GENDERS = [
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'other', label: 'Other' },
] as const;

function Tick({
  name,
  label,
  value,
  defaultChecked,
  onChange,
}: {
  name: string;
  label: string;
  value?: string;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
}) {
  return (
    <label className={local.choice}>
      <Checkbox
        name={name}
        {...(value === undefined ? {} : { value })}
        {...(defaultChecked === undefined ? {} : { defaultChecked })}
        {...(onChange === undefined ? {} : { onCheckedChange: onChange })}
      />
      {label}
    </label>
  );
}

/** Runs a one-click action (no form) and toasts its answer. */
function useOneClick(): [boolean, (run: () => Promise<ActionState>) => Promise<boolean>] {
  const [pending, startTransition] = useTransition();
  const go = (run: () => Promise<ActionState>) =>
    new Promise<boolean>((resolve) => {
      startTransition(async () => {
        const result = await run();
        if (result.status === 'error') toast.error(result.message);
        else toast.success(result.message);
        resolve(result.status !== 'error');
      });
    });
  return [pending, go];
}

export function AddLeaveTypeButton(): React.JSX.Element {
  return (
    <ActionDialog
      action={createLeaveTypeAction}
      trigger={<Button>Add leave type</Button>}
      title="Add leave type"
      submitLabel="Save"
      formId="add-leave-type-form"
    >
      {(state) => {
        const kept = state.status === 'error' ? (state.fields ?? {}) : {};
        const errors = state.fieldErrors ?? {};
        return (
          <div className={local.fields}>
            <Field
              label="Key"
              hint="Lower-case letters, digits and _; cannot change later."
              error={errors.key}
            >
              {(control) => (
                <Input
                  {...control}
                  name="key"
                  maxLength={40}
                  autoComplete="off"
                  defaultValue={kept.key ?? ''}
                />
              )}
            </Field>
            <Field label="Name" error={errors.name}>
              {(control) => (
                <Input
                  {...control}
                  name="name"
                  maxLength={120}
                  autoComplete="off"
                  defaultValue={kept.name ?? ''}
                />
              )}
            </Field>
            <Tick
              name="paid"
              label="Paid leave"
              defaultChecked={kept.paid === undefined ? true : kept.paid === 'on'}
            />
            <Tick
              name="sensitive"
              label="Private: hide the type from colleagues"
              defaultChecked={kept.sensitive === 'on'}
            />
          </div>
        );
      }}
    </ActionDialog>
  );
}

export function LeaveTypeForm({ type }: { type: LeaveTypeDto }): React.JSX.Element {
  const [state, formAction, pending] = useActionState(updateLeaveTypeAction, IDLE);
  const [confirmState, confirmAction, confirming] = useActionState(updateLeaveTypeAction, IDLE);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const errors = state.fieldErrors ?? {};
  return (
    <div className={local.fields}>
      <form noValidate aria-label="Leave type details" action={formAction} className={styles.form}>
        <input type="hidden" name="id" value={type.id} />
        <input type="hidden" name="expectedVersion" value={type.version} />
        <Field label="Name" error={errors.name}>
          {(control) => (
            <Input
              {...control}
              name="name"
              maxLength={120}
              autoComplete="off"
              defaultValue={kept.name ?? type.name}
            />
          )}
        </Field>
        <Tick
          name="paid"
          label="Paid leave"
          defaultChecked={kept.paid === undefined ? type.paid : kept.paid === 'on'}
        />
        <Tick
          name="sensitive"
          label="Private: hide the type from colleagues"
          defaultChecked={kept.sensitive === undefined ? type.sensitive : kept.sensitive === 'on'}
        />
        <div className={styles.actions}>
          <Button type="submit" disabled={pending}>
            Save
          </Button>
          <div className={styles.status}>
            <FormStatus state={state} pending={pending} />
          </div>
        </div>
      </form>
      {type.confirmed ? null : (
        <form noValidate aria-label="Confirm leave type" action={confirmAction}>
          <input type="hidden" name="id" value={type.id} />
          <input type="hidden" name="expectedVersion" value={type.version} />
          <div className={styles.actions}>
            <Badge tone="warning">{DEFAULT_PLEASE_CONFIRM}</Badge>
            <Button type="submit" variant="secondary" disabled={confirming}>
              Confirm
            </Button>
            <div className={styles.status}>
              <FormStatus state={confirmState} pending={confirming} />
            </div>
          </div>
        </form>
      )}
    </div>
  );
}

export function ActivateButton({
  id,
  version,
}: {
  id: string;
  version: number;
}): React.JSX.Element {
  const [pending, go] = useOneClick();
  return (
    <Button
      type="button"
      disabled={pending}
      onClick={() => void go(() => activateLeaveTypeAction(id, version))}
    >
      Activate
    </Button>
  );
}

export function RetireButton({
  id,
  version,
  name,
}: {
  id: string;
  version: number;
  name: string;
}): React.JSX.Element {
  const [, go] = useOneClick();
  return (
    <ConfirmDialog
      trigger={
        <Button type="button" variant="secondary">
          Retire
        </Button>
      }
      title={`Retire ${name}?`}
      description="People can no longer request it. Balances and past leave stay."
      confirmLabel="Retire"
      destructive
      onConfirm={() => go(() => retireLeaveTypeAction(id, version))}
    />
  );
}

export function AddRuleButton({
  typeId,
  version,
  defaultFrom,
}: {
  typeId: string;
  version: number;
  defaultFrom: string;
}): React.JSX.Element {
  return (
    <ActionDialog
      action={addRuleAction}
      trigger={<Button variant="secondary">Add rule</Button>}
      title="Add rule"
      submitLabel="Save"
      formId="add-rule-form"
      size="large"
    >
      {(state) => (
        <RuleFields state={state} typeId={typeId} version={version} defaultFrom={defaultFrom} />
      )}
    </ActionDialog>
  );
}

function RuleFields({
  state,
  typeId,
  version,
  defaultFrom,
}: {
  state: ActionState;
  typeId: string;
  version: number;
  defaultFrom: string;
}) {
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const errors = state.fieldErrors ?? {};
  const was = (name: string, fallback: boolean) =>
    kept[name] === undefined ? fallback : kept[name] === 'on';
  const listed = (name: string) => (kept[name] ?? '').split(',').filter(Boolean);
  const [negative, setNegative] = useState(was('allowNegative', false));
  const days = (name: string, label: string, hint?: string) => (
    <Field label={label} optional hint={hint} error={errors[name]}>
      {(control) => (
        <DecimalInput
          {...control}
          name={name}
          intDigits={3}
          scale={2}
          defaultValue={kept[name] ?? ''}
          {...(name === 'negativeLimitDays' ? { disabled: !negative } : {})}
        />
      )}
    </Field>
  );
  const whole = (name: string, label: string) => (
    <Field label={label} optional error={errors[name]}>
      {(control) => (
        <DecimalInput
          {...control}
          name={name}
          intDigits={4}
          scale={0}
          defaultValue={kept[name] ?? ''}
        />
      )}
    </Field>
  );
  return (
    <div className={local.fields}>
      <input type="hidden" name="id" value={typeId} />
      <input type="hidden" name="expectedVersion" value={version} />
      <div className={styles.formRow}>
        <Field label="From" error={errors.effectiveFrom}>
          {(control) => (
            <DatePicker
              {...control}
              name="effectiveFrom"
              validation="aria"
              defaultValue={kept.effectiveFrom ?? defaultFrom}
            />
          )}
        </Field>
        <Field label="To" optional error={errors.effectiveTo}>
          {(control) => (
            <DatePicker
              {...control}
              name="effectiveTo"
              validation="aria"
              defaultValue={kept.effectiveTo ?? ''}
            />
          )}
        </Field>
      </div>
      <Field label="How days are earned" error={errors.accrualMethod}>
        {(control) => (
          <Select
            {...control}
            name="accrualMethod"
            defaultValue={kept.accrualMethod || 'monthly'}
            options={Object.entries(LEAVE_ACCRUAL_METHOD_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        )}
      </Field>
      {days(
        'accrualDays',
        'Days earned',
        'Per year for "All at the start of the year"; per BS month for "Each BS month".',
      )}
      {days('maxBalanceDays', 'Most days a person can hold')}
      {days('carryForwardCapDays', 'Most days carried to the next year', 'Empty means no cap.')}
      {whole('carryForwardExpiryMonths', 'Carried days expire after (months)')}
      <fieldset className={local.fields}>
        <legend>Only for</legend>
        <div className={local.choices}>
          {GENDERS.map((g) => (
            <Tick
              key={g.value}
              name="genders"
              value={g.value}
              label={g.label}
              defaultChecked={listed('genders').includes(g.value)}
            />
          ))}
        </div>
      </fieldset>
      <fieldset className={local.fields}>
        <legend>Only these employment types</legend>
        <div className={local.choices}>
          {EMPLOYMENT_TYPES.map((t) => (
            <Tick
              key={t}
              name="employmentTypes"
              value={t}
              label={EMPLOYMENT_TYPE_LABELS[t]}
              defaultChecked={listed('employmentTypes').includes(t)}
            />
          ))}
        </div>
      </fieldset>
      {whole('minServiceDays', 'After days of service')}
      <Tick
        name="allowHalfDay"
        label="Half days allowed"
        defaultChecked={was('allowHalfDay', true)}
      />
      <Tick
        name="allowNegative"
        label="Allow a negative balance"
        defaultChecked={negative}
        onChange={setNegative}
      />
      {days('negativeLimitDays', 'Negative limit (days)')}
      <Tick
        name="countNonWorkingDays"
        label="Count weekends and holidays"
        defaultChecked={was('countNonWorkingDays', false)}
      />
      <Tick
        name="unpaidDeduction"
        label="Unpaid: deduct from pay"
        defaultChecked={was('unpaidDeduction', false)}
      />
      {whole('evidenceAfterDays', 'Paper needed after (days)')}
      {whole('maxConsecutiveDays', 'Longest leave in one go (days)')}
    </div>
  );
}

export function ConfirmRuleButton({
  typeId,
  policyId,
  version,
}: {
  typeId: string;
  policyId: string;
  version: number;
}): React.JSX.Element {
  const [pending, go] = useOneClick();
  return (
    <Button
      type="button"
      size="small"
      variant="secondary"
      disabled={pending}
      onClick={() => void go(() => confirmRuleAction(typeId, policyId, version))}
    >
      Confirm
    </Button>
  );
}

export function BasisForm({
  basis,
  version,
}: {
  basis: LeaveYearBasis;
  version: number | null;
}): React.JSX.Element {
  const [state, formAction, pending] = useActionState(saveYearBasisAction, IDLE);
  return (
    <form noValidate aria-label="Leave year basis" action={formAction} className={styles.form}>
      <input type="hidden" name="expectedVersion" value={version ?? ''} />
      <Field
        label="Leave year basis"
        hint="Choose this before you open the first leave year. Changing it later does not move existing years."
      >
        {(control) => (
          <Select
            {...control}
            name="basis"
            defaultValue={state.fields?.basis || basis}
            options={Object.entries(LEAVE_YEAR_BASIS_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        )}
      </Field>
      <div className={styles.actions}>
        {version === null ? <Badge tone="warning">{DEFAULT_PLEASE_CONFIRM}</Badge> : null}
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

export function OpenYearButton({
  label,
  startDate,
  endDate,
}: {
  label: string;
  startDate: string;
  endDate: string;
}): React.JSX.Element {
  return (
    <ActionDialog
      action={openLeaveYearAction}
      trigger={<Button variant="secondary">Open leave year</Button>}
      title="Open leave year"
      submitLabel="Save"
      formId="open-leave-year-form"
    >
      {(state) => {
        const kept = state.status === 'error' ? (state.fields ?? {}) : {};
        const errors = state.fieldErrors ?? {};
        return (
          <div className={local.fields}>
            <Field label="Label" error={errors.label}>
              {(control) => (
                <Input
                  {...control}
                  name="label"
                  maxLength={40}
                  autoComplete="off"
                  defaultValue={kept.label ?? label}
                />
              )}
            </Field>
            <Field label="From" error={errors.startDate}>
              {(control) => (
                <DatePicker
                  {...control}
                  name="startDate"
                  validation="aria"
                  defaultValue={kept.startDate ?? startDate}
                />
              )}
            </Field>
            <Field label="To" error={errors.endDate}>
              {(control) => (
                <DatePicker
                  {...control}
                  name="endDate"
                  validation="aria"
                  defaultValue={kept.endDate ?? endDate}
                />
              )}
            </Field>
          </div>
        );
      }}
    </ActionDialog>
  );
}

export function CloseYearButton({
  id,
  version,
  label,
}: {
  id: string;
  version: number;
  label: string;
}): React.JSX.Element {
  const [, go] = useOneClick();
  return (
    <ConfirmDialog
      trigger={
        <Button type="button" variant="secondary" size="small">
          Close leave year
        </Button>
      }
      title={`Close leave year ${label}?`}
      description="Unused days carry forward up to each rule's cap; the rest expire."
      confirmLabel="Close leave year"
      onConfirm={() => go(() => closeLeaveYearAction(id, version))}
    />
  );
}
