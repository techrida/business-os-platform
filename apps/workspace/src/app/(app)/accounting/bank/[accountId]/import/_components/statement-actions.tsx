'use client';

import { useActionState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';

import styles from '../../../bank.module.css';
import { discardStatementAction, importStatementAction } from '../actions';
import type { ActionState } from '../../../../../procurement/orders/_lib/state';

function reloadLink(href: string) {
  return <a href={href}>Reload this page</a>;
}

export function ImportForm({
  accountId,
  statementId,
  expectedVersion,
  needsOpening,
  needsClosing,
  idempotencyKey,
}: {
  accountId: string;
  statementId: string;
  expectedVersion: number;
  needsOpening: boolean;
  needsClosing: boolean;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    importStatementAction,
    { key: idempotencyKey },
  );
  const reloadHref = `/accounting/bank/${encodeURIComponent(accountId)}/import?statement=${encodeURIComponent(statementId)}`;
  return (
    <form noValidate action={formAction} className={styles.form}>
      <input type="hidden" name="accountId" value={accountId} />
      <input type="hidden" name="statementId" value={statementId} />
      <input type="hidden" name="expectedVersion" value={String(expectedVersion)} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {state.error ? (
        <Alert tone="error" role="alert" actions={state.reload ? reloadLink(reloadHref) : null}>
          {state.error}
        </Alert>
      ) : null}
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
      <div className={styles.actions}>
        <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
          Import
        </Button>
      </div>
      <p className={styles.note} role="status">
        {pending ? 'Importing the statement' : ''}
      </p>
    </form>
  );
}

export function DiscardForm({
  accountId,
  statementId,
  expectedVersion,
  idempotencyKey,
}: {
  accountId: string;
  statementId: string;
  expectedVersion: number;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    discardStatementAction,
    { key: idempotencyKey },
  );
  const reloadHref = `/accounting/bank/${encodeURIComponent(accountId)}/import?statement=${encodeURIComponent(statementId)}`;
  return (
    <form noValidate action={formAction} className={styles.form}>
      <input type="hidden" name="accountId" value={accountId} />
      <input type="hidden" name="statementId" value={statementId} />
      <input type="hidden" name="expectedVersion" value={String(expectedVersion)} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {state.error ? (
        <Alert tone="error" role="alert" actions={state.reload ? reloadLink(reloadHref) : null}>
          {state.error}
        </Alert>
      ) : null}
      <div className={styles.actions}>
        <Button
          type="submit"
          variant="secondary"
          disabled={pending}
          aria-busy={pending || undefined}
        >
          Discard
        </Button>
      </div>
      <p className={styles.note} role="status">
        {pending ? 'Discarding the preview' : ''}
      </p>
    </form>
  );
}
