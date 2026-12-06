'use client';

import type { PerformanceCycleDto } from '@bos/contracts';
import { useActionState, useRef, type ReactNode } from 'react';

import { createCycleAction, updateCycleAction } from '@/app/(app)/performance/cycles/actions';
import { IDLE } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/ui';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Select } from '@/components/ui/field';

import styles from './performance-admin.module.css';

// The create and edit form of a review cycle (P7 unit H24), and the confirm-then-post button its pages share.

export interface CycleFormProps {
  versions: readonly { id: string; label: string }[];
  cycle?: PerformanceCycleDto | undefined;
}

const DATES = [
  { name: 'selfDue', label: 'Self-review due' },
  { name: 'managerDue', label: 'Manager review due' },
  { name: 'releaseOn', label: 'Release on' },
] as const;

export function CycleForm({ versions, cycle }: CycleFormProps): React.JSX.Element {
  const [state, formAction, pending] = useActionState(
    cycle ? updateCycleAction : createCycleAction,
    IDLE,
  );
  if (versions.length === 0) {
    return (
      <EmptyState title="No published template" headingLevel={3}>
        Publish a template in Settings &gt; People &gt; Performance templates first.
      </EmptyState>
    );
  }
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const errors = state.fieldErrors ?? {};
  const initial = (name: keyof PerformanceCycleDto & string): string => {
    if (kept[name] !== undefined) return kept[name];
    const value = cycle?.[name];
    return typeof value === 'string' ? value : '';
  };
  return (
    <form
      noValidate
      aria-label={cycle ? 'Cycle details' : 'New cycle'}
      action={formAction}
      className={styles.section}
    >
      {cycle ? (
        <>
          <input type="hidden" name="id" value={cycle.id} />
          <input type="hidden" name="expectedVersion" value={cycle.version} />
        </>
      ) : null}
      <Field label="Name" error={errors.name}>
        {(control) => (
          <Input
            {...control}
            name="name"
            maxLength={160}
            autoComplete="off"
            defaultValue={initial('name')}
          />
        )}
      </Field>
      <div className={styles.row}>
        <Field label="Period start" error={errors.periodStart}>
          {(control) => (
            <DatePicker
              {...control}
              name="periodStart"
              validation="aria"
              defaultValue={initial('periodStart')}
            />
          )}
        </Field>
        <Field label="Period end" error={errors.periodEnd}>
          {(control) => (
            <DatePicker
              {...control}
              name="periodEnd"
              validation="aria"
              defaultValue={initial('periodEnd')}
            />
          )}
        </Field>
      </div>
      <Field label="Template version" error={errors.templateVersionId}>
        {(control) => (
          <Select
            {...control}
            name="templateVersionId"
            defaultValue={initial('templateVersionId')}
            placeholder="Choose a template version"
          >
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className={styles.row}>
        {DATES.map((date) => (
          <Field key={date.name} label={date.label} optional>
            {(control) => (
              <DatePicker
                {...control}
                name={date.name}
                validation="aria"
                defaultValue={initial(date.name)}
              />
            )}
          </Field>
        ))}
      </div>
      <div className={styles.row}>
        <Button type="submit" disabled={pending}>
          Save
        </Button>
        <FormStatus state={state} pending={pending} />
      </div>
    </form>
  );
}

export interface ConfirmSubmitProps {
  /** A Server Action, or a `useActionState` dispatcher. */
  action: (formData: FormData) => void | Promise<void>;
  /** Hidden fields the form posts. */
  fields: Readonly<Record<string, string>>;
  /** The trigger button's text. */
  label: string;
  title: string;
  description?: string | undefined;
  confirmLabel: string;
  destructive?: boolean | undefined;
  variant?: 'primary' | 'secondary' | undefined;
  children?: ReactNode;
}

/** A button that asks first, then posts a form of hidden fields. */
export function ConfirmSubmit({
  action,
  fields,
  label,
  title,
  description,
  confirmLabel,
  destructive,
  variant,
  children,
}: ConfirmSubmitProps): React.JSX.Element {
  const form = useRef<HTMLFormElement>(null);
  return (
    <form noValidate ref={form} action={action} className={styles.row}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <ConfirmDialog
        trigger={<Button variant={variant}>{label}</Button>}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        destructive={destructive}
        onConfirm={() => {
          form.current?.requestSubmit();
        }}
      />
      {children}
    </form>
  );
}
