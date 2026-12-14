'use client';

import {
  EXPENSE_LIMIT_BASES,
  EXPENSE_LIMIT_BREACH_ACTIONS,
  ROLE_KEYS,
  type ExpenseAccount,
  type ExpenseCategoryDto,
  type ExpenseLimitDto,
} from '@bos/contracts';
import { useActionState, useEffect, useRef, useState } from 'react';

import {
  EXPENSE_LIMIT_BASIS_LABELS,
  EXPENSE_LIMIT_BREACH_LABELS,
} from '@/components/people/labels/expenses';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { DecimalInput, MoneyInput } from '@/components/ui/number-input';
import { toast } from '@/components/ui/toast';

import styles from '../../_components/settings.module.css';
import { IDLE, type ActionState } from '../../action-state';
import { FormStatus } from '../../ui';
import { roleLabel } from '../../users/role-checkboxes';
import {
  createCategoryAction,
  createLimitAction,
  saveBandsAction,
  saveAdvancesAction,
  updateCategoryAction,
  updateLimitAction,
} from './actions';

export const CATEGORY_FORM_ID = 'expense-category-form';
export const LIMIT_FORM_ID = 'expense-limit-form';

export interface CategoryChoices {
  accounts: readonly ExpenseAccount[];
}
export interface LimitChoices {
  categories: readonly ExpenseCategoryDto[];
  departments: readonly { id: string; name: string }[];
}
export interface BandValue {
  value: string;
  version: number | null;
}

/** Calls `onDone` once per successful save, however often the caller hands a new `onDone`. */
function useDone(state: ActionState, onDone: (() => void) | undefined) {
  const handled = useRef<ActionState | null>(null);
  useEffect(() => {
    if (state.status !== 'ok' || handled.current === state) return;
    handled.current = state;
    onDone?.();
  }, [state, onDone]);
}

function CheckField({
  name,
  label,
  defaultChecked,
}: {
  name: string;
  label: string;
  defaultChecked: boolean;
}) {
  const id = `${name}-check`;
  return (
    <div className={styles.actions}>
      <Checkbox id={id} name={name} defaultChecked={defaultChecked} />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------------------------

export function CategoryForm({
  category,
  accounts,
  onDone,
}: {
  category?: ExpenseCategoryDto | undefined;
  accounts: readonly ExpenseAccount[];
  onDone?: (() => void) | undefined;
}) {
  const [state, formAction, pending] = useActionState(
    category ? updateCategoryAction : createCategoryAction,
    IDLE,
  );
  useDone(state, onDone);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const errors = state.fieldErrors ?? {};
  const options = accounts
    .filter((a) => a.status === 'active' || a.id === category?.expenseAccountId)
    .map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }));
  const receiptRequired =
    kept.name !== undefined ? kept.receiptRequired === 'on' : (category?.receiptRequired ?? true);
  return (
    <form
      id={CATEGORY_FORM_ID}
      noValidate
      action={formAction}
      className={styles.form}
      aria-label={category ? `Edit ${category.name}` : 'New category'}
    >
      {category ? (
        <>
          <input type="hidden" name="id" value={category.id} />
          <input type="hidden" name="expectedVersion" value={category.version} />
        </>
      ) : null}
      <Field label="Name" error={errors.name}>
        {(control) => (
          <Input
            {...control}
            name="name"
            required
            maxLength={120}
            autoComplete="off"
            defaultValue={kept.name ?? category?.name ?? ''}
          />
        )}
      </Field>
      <Field label="Expense account" error={errors.expenseAccountId}>
        {(control) => (
          <Select
            {...control}
            name="expenseAccountId"
            required
            options={[{ value: '', label: 'Choose an account' }, ...options]}
            defaultValue={kept.expenseAccountId ?? category?.expenseAccountId ?? ''}
          />
        )}
      </Field>
      <CheckField name="receiptRequired" label="Receipt needed" defaultChecked={receiptRequired} />
      <Field label="No receipt needed below (NPR)" optional error={errors.receiptExemptBelowNpr}>
        {(control) => (
          <MoneyInput
            {...control}
            name="receiptExemptBelowNpr"
            currency="NPR"
            defaultValue={kept.receiptExemptBelowNpr ?? category?.receiptExemptBelowNpr ?? ''}
          />
        )}
      </Field>
      {category ? (
        <CheckField
          name="retired"
          label="Retired"
          defaultChecked={
            kept.name !== undefined ? kept.retired === 'on' : category.status === 'retired'
          }
        />
      ) : null}
      <FormStatus state={state} pending={pending} successToast={false} />
    </form>
  );
}

export function AddCategoryButton({ accounts }: CategoryChoices) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>Add category</Button>}
      title="New category"
      footer={
        <Button type="submit" form={CATEGORY_FORM_ID}>
          Save
        </Button>
      }
    >
      <CategoryForm
        accounts={accounts}
        onDone={() => {
          setOpen(false);
          toast.success('Category saved.');
        }}
      />
    </Dialog>
  );
}

export function EditCategoryButton({
  accounts,
  category,
}: CategoryChoices & { category: ExpenseCategoryDto }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" aria-label={`Edit ${category.name}`}>
          Edit
        </Button>
      }
      title={`Edit ${category.name}`}
      footer={
        <Button type="submit" form={CATEGORY_FORM_ID}>
          Save
        </Button>
      }
    >
      <CategoryForm
        category={category}
        accounts={accounts}
        onDone={() => {
          setOpen(false);
          toast.success('Category saved.');
        }}
      />
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------

export function LimitForm({
  limit,
  categories,
  departments,
  onDone,
}: LimitChoices & { limit?: ExpenseLimitDto | undefined; onDone?: (() => void) | undefined }) {
  const [state, formAction, pending] = useActionState(
    limit ? updateLimitAction : createLimitAction,
    IDLE,
  );
  useDone(state, onDone);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const errors = state.fieldErrors ?? {};
  return (
    <form
      id={LIMIT_FORM_ID}
      noValidate
      action={formAction}
      className={styles.form}
      aria-label={limit ? 'Edit limit' : 'New limit'}
    >
      {limit ? (
        <>
          <input type="hidden" name="id" value={limit.id} />
          <input type="hidden" name="expectedVersion" value={limit.version} />
        </>
      ) : null}
      <Field label="Category" error={errors.categoryId}>
        {(control) => (
          <Select
            {...control}
            name="categoryId"
            options={[
              { value: '', label: 'Any category' },
              ...categories
                .filter((c) => c.status === 'active' || c.id === limit?.categoryId)
                .map((c) => ({ value: c.id, label: c.name })),
            ]}
            defaultValue={kept.categoryId ?? limit?.categoryId ?? ''}
          />
        )}
      </Field>
      <Field label="Role" error={errors.roleKey}>
        {(control) => (
          <Select
            {...control}
            name="roleKey"
            options={[
              { value: '', label: 'Any role' },
              ...ROLE_KEYS.map((r) => ({ value: r, label: roleLabel(r) })),
            ]}
            defaultValue={kept.roleKey ?? limit?.roleKey ?? ''}
          />
        )}
      </Field>
      <Field label="Department" error={errors.departmentId}>
        {(control) => (
          <Select
            {...control}
            name="departmentId"
            options={[
              { value: '', label: 'Any department' },
              ...departments.map((d) => ({ value: d.id, label: d.name })),
            ]}
            defaultValue={kept.departmentId ?? limit?.departmentId ?? ''}
          />
        )}
      </Field>
      <Field label="Basis" error={errors.basis}>
        {(control) => (
          <Select
            {...control}
            name="basis"
            required
            options={EXPENSE_LIMIT_BASES.map((b) => ({
              value: b,
              label: EXPENSE_LIMIT_BASIS_LABELS[b],
            }))}
            defaultValue={kept.basis ?? limit?.basis ?? 'per_claim'}
          />
        )}
      </Field>
      <Field label="Limit (NPR)" error={errors.limitNpr}>
        {(control) => (
          <MoneyInput
            {...control}
            name="limitNpr"
            currency="NPR"
            required
            defaultValue={kept.limitNpr ?? limit?.limitNpr ?? ''}
          />
        )}
      </Field>
      <Field label="When over" error={errors.onBreach}>
        {(control) => (
          <Select
            {...control}
            name="onBreach"
            required
            options={EXPENSE_LIMIT_BREACH_ACTIONS.map((a) => ({
              value: a,
              label: EXPENSE_LIMIT_BREACH_LABELS[a],
            }))}
            defaultValue={kept.onBreach ?? limit?.onBreach ?? 'escalate'}
          />
        )}
      </Field>
      <Field label="From" error={errors.effectiveFrom}>
        {(control) => (
          <DatePicker
            {...control}
            name="effectiveFrom"
            validation="aria"
            required
            defaultValue={kept.effectiveFrom ?? limit?.effectiveFrom ?? ''}
          />
        )}
      </Field>
      <Field label="To" optional error={errors.effectiveTo}>
        {(control) => (
          <DatePicker
            {...control}
            name="effectiveTo"
            validation="aria"
            defaultValue={kept.effectiveTo ?? limit?.effectiveTo ?? ''}
          />
        )}
      </Field>
      <FormStatus state={state} pending={pending} successToast={false} />
    </form>
  );
}

export function AddLimitButton({ categories, departments }: LimitChoices) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>Add limit</Button>}
      title="New limit"
      footer={
        <Button type="submit" form={LIMIT_FORM_ID}>
          Save
        </Button>
      }
    >
      <LimitForm
        categories={categories}
        departments={departments}
        onDone={() => {
          setOpen(false);
          toast.success('Limit saved.');
        }}
      />
    </Dialog>
  );
}

export function EditLimitButton({
  categories,
  departments,
  limit,
}: LimitChoices & { limit: ExpenseLimitDto }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" aria-label="Edit limit">
          Edit
        </Button>
      }
      title="Edit limit"
      footer={
        <Button type="submit" form={LIMIT_FORM_ID}>
          Save
        </Button>
      }
    >
      <LimitForm
        limit={limit}
        categories={categories}
        departments={departments}
        onDone={() => {
          setOpen(false);
          toast.success('Limit saved.');
        }}
      />
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Approval bands
// ---------------------------------------------------------------------------------------------

export function BandsForm({ management, founder }: { management: BandValue; founder: BandValue }) {
  const [state, formAction, pending] = useActionState(saveBandsAction, IDLE);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const errors = state.fieldErrors ?? {};
  const band = (name: 'management' | 'founder', label: string, current: BandValue) => (
    <div className={styles.actions}>
      <input type="hidden" name={`${name}Version`} value={current.version ?? ''} />
      <input type="hidden" name={`${name}Saved`} value={current.value} />
      <Field label={label} error={errors[name]}>
        {(control) => (
          <MoneyInput
            {...control}
            name={name}
            currency="NPR"
            required
            defaultValue={kept[name] ?? current.value}
          />
        )}
      </Field>
      {current.version === null ? <Badge tone="warning">Default, please confirm</Badge> : null}
    </div>
  );
  return (
    <form noValidate action={formAction} className={styles.form} aria-label="Approval bands">
      {band('management', 'Management approves above (NPR)', management)}
      {band('founder', 'Founder approves above (NPR)', founder)}
      <div className={styles.foot}>
        <FormStatus state={state} pending={pending} />
        <Button type="submit" disabled={pending}>
          Save
        </Button>
      </div>
    </form>
  );
}

export function AdvancesSettingsForm({
  settlementDays,
  settlementVersion,
  writeOffEnabled,
  writeOffVersion,
}: {
  settlementDays: number | null;
  settlementVersion: number | null;
  writeOffEnabled: boolean;
  writeOffVersion: number | null;
}) {
  const [state, formAction, pending] = useActionState(saveAdvancesAction, IDLE);
  const [allowWriteOff, setAllowWriteOff] = useState(writeOffEnabled);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const parsedDays = kept.settlementDays ?? (settlementDays === null ? '' : String(settlementDays));
  return (
    <form noValidate action={formAction} className={styles.form} aria-label="Advance settings">
      <input type="hidden" name="settlementVersion" value={settlementVersion ?? ''} />
      <input type="hidden" name="writeOffVersion" value={writeOffVersion ?? ''} />
      <input
        type="hidden"
        name="settlementSaved"
        value={settlementDays === null ? '' : String(settlementDays)}
      />
      <input type="hidden" name="writeOffSaved" value={writeOffEnabled ? 'true' : 'false'} />
      <div className={styles.actions}>
        <Field
          label="Settle within (days)"
          optional
          hint="Empty means advances cannot be requested."
          error={state.fieldErrors?.settlementDays}
        >
          {(control) => (
            <DecimalInput
              {...control}
              name="settlementDays"
              intDigits={3}
              scale={0}
              defaultValue={parsedDays}
            />
          )}
        </Field>
        {settlementDays === null ? <Badge tone="warning">Not set</Badge> : null}
      </div>
      <div className={styles.actions}>
        <Checkbox
          id="advance-write-off-enabled"
          name="writeOffEnabled"
          checked={allowWriteOff}
          onCheckedChange={setAllowWriteOff}
        />
        <label htmlFor="advance-write-off-enabled">Allow write-off</label>
      </div>
      <p className={styles.help}>
        Switch on only after Finance has the posting rule for written-off advances.
      </p>
      <div className={styles.foot}>
        <FormStatus state={state} pending={pending} />
        <Button type="submit" disabled={pending}>
          Save
        </Button>
      </div>
    </form>
  );
}
