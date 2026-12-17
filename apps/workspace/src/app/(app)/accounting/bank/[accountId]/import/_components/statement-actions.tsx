'use client';

import { useActionState, type ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';

import styles from '../../../bank.module.css';
import { discardStatementAction, importStatementAction } from '../actions';
import type { ActionState } from '../../../../../procurement/orders/_lib/state';

function StatementActionForm({
  accountId,
  statementId,
  expectedVersion,
  idempotencyKey,
  action,
  label,
  pendingText,
  variant,
  children,
}: {
  accountId: string;
  statementId: string;
  expectedVersion: number;
  idempotencyKey: string;
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  label: string;
  pendingText: string;
  variant?: 'secondary';
  children?: (state: ActionState) => ReactNode;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {
    key: idempotencyKey,
  });
  const reloadHref = `/accounting/bank/${encodeURIComponent(accountId)}/import?statement=${encodeURIComponent(statementId)}`;
  return (
    <form noValidate action={formAction} className={styles.form}>
      <input type="hidden" name="accountId" value={accountId} />
      <input type="hidden" name="statementId" value={statementId} />
      <input type="hidden" name="expectedVersion" value={String(expectedVersion)} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {state.error ? (
        <Alert
          tone="error"
          role="alert"
          actions={state.reload ? <a href={reloadHref}>Reload this page</a> : null}
        >
          {state.error}
        </Alert>
      ) : null}
      {children?.(state)}
      <div className={styles.actions}>
        <Button type="submit" variant={variant} disabled={pending} aria-busy={pending || undefined}>
          {label}
        </Button>
      </div>
      <p className={styles.note} role="status">
        {pending ? pendingText : ''}
      </p>
    </form>
  );
}

export function ImportForm({
  needsOpening,
  needsClosing,
  ...rest
}: {
  accountId: string;
  statementId: string;
  expectedVersion: number;
  needsOpening: boolean;
  needsClosing: boolean;
  idempotencyKey: string;
}) {
  return (
    <StatementActionForm
      {...rest}
      action={importStatementAction}
      label="Import"
      pendingText="Importing the statement"
    >
      {(state) => (
        <>
          {needsOpening ? (
            <Field label="Opening balance" optional error={state.errors?.openingBalance}>
              {(control) => <Input name="openingBalance" inputMode="decimal" {...control} />}
            </Field>
          ) : null}
          {needsClosing ? (
            <Field label="Closing balance" optional error={state.errors?.closingBalance}>
              {(control) => <Input name="closingBalance" inputMode="decimal" {...control} />}
            </Field>
          ) : null}
        </>
      )}
    </StatementActionForm>
  );
}

export function DiscardForm(props: {
  accountId: string;
  statementId: string;
  expectedVersion: number;
  idempotencyKey: string;
}) {
  return (
    <StatementActionForm
      {...props}
      action={discardStatementAction}
      label="Discard"
      pendingText="Discarding the preview"
      variant="secondary"
    />
  );
}
