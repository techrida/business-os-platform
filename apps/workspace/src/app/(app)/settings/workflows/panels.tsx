'use client';

import { useActionState, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { DateTimePicker } from '@/components/ui/date-time-picker';
import { ConfirmDialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { Field, Input, Textarea } from '@/components/ui/field';
import { SuggestInput } from '@/components/ui/suggest-input';

import adminStyles from '../admin.module.css';
import { IDLE, type ActionState } from '../action-state';
import { FormStatus } from '../ui';
import { addMemberAction, createDelegationAction, createGroupAction } from './actions';
import { UserField, type UserOption } from './user-field';
import styles from './workflows.module.css';

type ServerAction = (previous: ActionState, formData: FormData) => Promise<ActionState>;

type RowVariant = 'primary' | 'quiet' | 'danger' | 'dangerOutline';

const LOOK: Record<
  RowVariant,
  { variant: 'primary' | 'secondary' | 'ghost'; className: string | undefined }
> = {
  primary: { variant: 'primary', className: undefined },
  quiet: { variant: 'secondary', className: undefined },
  // Remove: a quiet red text button, so a list of members is not a column of red outlines.
  danger: { variant: 'ghost', className: adminStyles.danger },
  // Revoke, Delete: the same red, with an outline so it reads as a decision.
  dangerOutline: {
    variant: 'secondary',
    className: `${adminStyles.danger ?? ''} ${adminStyles.dangerOutline ?? ''}`.trim(),
  },
};

/**
 * A one-button form for a row action (publish, delete, remove, revoke). The Server Action is passed
 * in from the page. `confirmText` asks first for anything that is hard to undo.
 */
export function ActionButton({
  action,
  fields,
  label,
  hiddenLabel,
  variant = 'quiet',
  confirmText,
}: {
  action: ServerAction;
  fields: Record<string, string>;
  label: string;
  /** Extra words for screen readers, so "Remove" says who or what it removes. */
  hiddenLabel?: string;
  variant?: RowVariant;
  confirmText?: string;
}) {
  const [state, formAction, pending] = useActionState(action, IDLE);
  const look = LOOK[variant];
  const button = (
    <Button
      type={confirmText ? 'button' : 'submit'}
      variant={look.variant}
      size="small"
      className={look.className}
      disabled={pending}
    >
      {label}
      {hiddenLabel ? <span className="sr-only"> {hiddenLabel}</span> : null}
    </Button>
  );
  if (confirmText) {
    return (
      <ConfirmDialog
        trigger={button}
        title={hiddenLabel ? `${label} ${hiddenLabel}?` : `${label}?`}
        description={confirmText}
        confirmLabel={label}
        destructive={variant === 'danger' || variant === 'dangerOutline'}
        onConfirm={async () => {
          const data = new FormData();
          for (const [name, value] of Object.entries(fields)) data.set(name, value);
          try {
            const result = await action(IDLE, data);
            if (result.status === 'error') {
              toast.error(result.message);
              return false;
            }
            toast.success(result.message);
            return true;
          } catch {
            toast.error('Could not confirm the change. Refresh to check its status.');
            return false;
          }
        }}
      />
    );
  }
  return (
    <form noValidate action={formAction} className={styles.rowAction}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {button}
      <FormStatus state={state} pending={pending} />
    </form>
  );
}

/**
 * Publish for the small-team rule (F1-Q11 a): the caller saved this draft and nobody else may publish it,
 * so they may, with a reason the API audits. The reason box replaces the usual confirm dialog, and the
 * sentence that dialog would show sits beside it.
 */
export function SoleEligiblePublishForm({
  action,
  fields,
  hiddenLabel,
}: {
  action: ServerAction;
  fields: Record<string, string>;
  hiddenLabel?: string;
}) {
  const [state, formAction, pending] = useActionState(action, IDLE);
  const [reasonError, setReasonError] = useState<string | undefined>();
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const form = event.currentTarget;
    const reason = new FormData(form).get('reason');
    if (typeof reason === 'string' && reason.trim() !== '') return;
    event.preventDefault();
    setReasonError('Enter a reason for publishing.');
    form.querySelector<HTMLElement>('[name="reason"]')?.focus();
  }
  return (
    <form noValidate action={formAction} onSubmit={onSubmit} className={styles.form}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <span className={styles.hint}>
        You are the only person who can publish this; a reason is required.
      </span>
      <Field
        label="Reason for publishing"
        hint="New requests will use this version, and the version in use will be retired."
        error={reasonError}
      >
        {(control) => (
          <Textarea
            {...control}
            name="reason"
            required
            maxLength={500}
            rows={2}
            onChange={() => setReasonError(undefined)}
          />
        )}
      </Field>
      <div className={styles.formActions}>
        <Button type="submit" variant="primary" size="small" disabled={pending}>
          Publish
          {hiddenLabel ? <span className="sr-only"> {hiddenLabel}</span> : null}
        </Button>
      </div>
      <FormStatus state={state} pending={pending} />
    </form>
  );
}

export function CreateGroupForm() {
  const [state, formAction, pending] = useActionState(createGroupAction, IDLE);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const fieldErrors = state.status === 'error' ? (state.fieldErrors ?? {}) : {};
  return (
    <form noValidate action={formAction} className={styles.form}>
      <div className={styles.formRow}>
        <Field label="Group name" error={fieldErrors.name}>
          {(control) => (
            <Input
              {...control}
              name="name"
              required
              autoComplete="off"
              defaultValue={kept.name ?? ''}
            />
          )}
        </Field>
        <Field label="Key" error={fieldErrors.key}>
          {(control) => (
            <Input
              {...control}
              name="key"
              required
              autoComplete="off"
              pattern="[a-z][a-z0-9_.\-]{0,63}"
              placeholder="finance-approvers"
              defaultValue={kept.key ?? ''}
            />
          )}
        </Field>
      </div>
      <div className={styles.formActions}>
        <Button type="submit" disabled={pending}>
          Create group
        </Button>
      </div>
      <FormStatus state={state} pending={pending} />
    </form>
  );
}

/**
 * Counts the successes of a form action. A person picker keyed on it starts empty again after each one, as the
 * form reset React runs after an action cannot clear the picker's own state.
 */
function useSuccessCount(state: { status: string }): number {
  const [seen, setSeen] = useState({ state, count: 0 });
  if (seen.state !== state) {
    setSeen({ state, count: seen.count + (state.status === 'ok' ? 1 : 0) });
  }
  return seen.count;
}

export function AddMemberForm({
  groupId,
  groupName,
  users,
}: {
  groupId: string;
  groupName: string;
  users: readonly UserOption[] | null;
}) {
  const [state, formAction, pending] = useActionState(addMemberAction, IDLE);
  const saved = useSuccessCount(state);
  // Controlled, so the form reset React runs after a refused add keeps the dates: an empty window means no limit,
  // and a second click on a wiped form would add the member without one. Cleared after each success.
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [clearedAt, setClearedAt] = useState(saved);
  if (clearedAt !== saved) {
    setClearedAt(saved);
    setValidFrom('');
    setValidTo('');
  }
  return (
    <form noValidate action={formAction} className={styles.form}>
      <input type="hidden" name="groupId" value={groupId} />
      <div className={styles.addRow}>
        <UserField
          key={saved}
          name="userId"
          label={
            <>
              Add a member<span className="sr-only"> to {groupName}</span>
            </>
          }
          users={users}
          error={state.status === 'error' ? state.fieldErrors?.userId : undefined}
        />
        <Button type="submit" variant="secondary" disabled={pending || !users?.length}>
          Add
        </Button>
      </div>
      <div className={styles.formRow}>
        <Field label="Member from" optional>
          {(control) => (
            <DateTimePicker
              {...control}
              name="validFrom"
              value={validFrom}
              onChange={setValidFrom}
            />
          )}
        </Field>
        <Field label="Member until" optional>
          {(control) => (
            <DateTimePicker {...control} name="validTo" value={validTo} onChange={setValidTo} />
          )}
        </Field>
      </div>
      <p className={styles.hint}>
        Optional. Nepal time. Outside these dates the person is not an approver.
      </p>
      <FormStatus state={state} pending={pending} />
    </form>
  );
}

export function DelegationForm({
  users,
  documentTypes,
}: {
  users: readonly UserOption[] | null;
  documentTypes: readonly string[];
}) {
  const [state, formAction, pending] = useActionState(createDelegationAction, IDLE);
  const saved = useSuccessCount(state);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  // Controlled, so the form reset React runs after every action keeps the times a refusal sent back.
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [startsAtError, setStartsAtError] = useState<string | undefined>();
  const [endsAtError, setEndsAtError] = useState<string | undefined>();
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const form = event.currentTarget;
    const missing = [
      {
        name: 'startsAt',
        value: startsAt,
        report: setStartsAtError,
        message: 'Enter the start time.',
      },
      { name: 'endsAt', value: endsAt, report: setEndsAtError, message: 'Enter the end time.' },
    ].filter((time) => time.value === '');
    if (missing.length === 0) return;
    event.preventDefault();
    for (const time of missing) time.report(time.message);
    form
      .querySelector(`input[name="${missing[0]!.name}"]`)
      ?.parentElement?.querySelector<HTMLElement>('[data-placeholder]')
      ?.focus();
  }
  return (
    <form noValidate action={formAction} onSubmit={onSubmit} className={styles.form}>
      <div className={styles.formRow}>
        <UserField
          key={`from-${saved}`}
          name="fromUserId"
          label="Handing over (from)"
          users={users}
          defaultValue={kept.fromUserId ?? ''}
        />
        <UserField
          key={`to-${saved}`}
          name="toUserId"
          label="Taking over (to)"
          users={users}
          defaultValue={kept.toUserId ?? ''}
        />
      </div>
      <div className={styles.formRow}>
        <Field label="Starts" error={startsAtError}>
          {(control) => (
            <DateTimePicker
              {...control}
              name="startsAt"
              value={startsAt}
              onChange={(value) => {
                setStartsAt(value);
                setStartsAtError(undefined);
              }}
              required
            />
          )}
        </Field>
        <Field label="Ends" error={endsAtError}>
          {(control) => (
            <DateTimePicker
              {...control}
              name="endsAt"
              value={endsAt}
              onChange={(value) => {
                setEndsAt(value);
                setEndsAtError(undefined);
              }}
              required
            />
          )}
        </Field>
        <Field label="Document type" optional>
          {(control) => (
            <SuggestInput
              {...control}
              name="documentType"
              suggestions={documentTypes}
              autoComplete="off"
              placeholder="All documents"
              defaultValue={kept.documentType ?? ''}
            />
          )}
        </Field>
      </div>
      <Field label="Reason">
        {(control) => (
          <Textarea
            {...control}
            name="reason"
            required
            maxLength={500}
            rows={2}
            defaultValue={kept.reason ?? ''}
          />
        )}
      </Field>
      <p className={styles.hint}>
        Times are Nepal time (UTC+05:45). While it runs, the person taking over can act on steps
        that were meant for the person handing over.
      </p>
      <div className={styles.formActions}>
        <Button type="submit" disabled={pending || !users?.length}>
          Create delegation
        </Button>
      </div>
      <FormStatus state={state} pending={pending} />
    </form>
  );
}
