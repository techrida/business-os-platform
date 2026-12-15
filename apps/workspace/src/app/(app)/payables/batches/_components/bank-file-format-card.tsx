'use client';

import { useActionState, useId, useRef, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Panel } from '@/components/ui/panel';

import styles from '../../payables.module.css';
import { setBankFileFormatAction } from '../actions';
import type { ActionState } from '../_lib/state';

export function BankFileFormatCard({
  confirmed,
  version,
}: {
  confirmed: boolean;
  version: number | null;
}): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    setBankFileFormatAction,
    { key: '' },
  );
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const value = confirmed ? 'false' : 'true';
  const triggerLabel = confirmed
    ? 'Change bank file format confirmation'
    : 'Mark as confirmed by the bank';

  return (
    <Panel title="Bank file format" description={confirmed ? 'Confirmed' : 'Not confirmed'}>
      <ActionDialog
        formId={formId}
        pending={pending}
        done={state.done !== undefined}
        refreshOnDone
        triggerLabel={triggerLabel}
        triggerVariant="secondary"
        title={triggerLabel}
        intro={
          confirmed
            ? 'Update whether the bank has confirmed that it accepts this file format.'
            : 'Record that the bank confirmed that it accepts this file format.'
        }
        submitLabel="Save"
      >
        <div ref={wrap}>
          {state.done ? (
            <p role="status">{state.done}</p>
          ) : (
            <form noValidate id={formId} action={formAction} className={styles.form}>
              <input type="hidden" name="value" value={value} />
              <input type="hidden" name="expectedVersion" value={version ?? ''} />
              {state.error ? (
                <Alert ref={summary} tabIndex={-1} tone="error" role="alert">
                  {state.error}
                </Alert>
              ) : null}
              <p>
                {confirmed
                  ? 'The current format is marked as confirmed.'
                  : 'The current format is marked as not confirmed.'}
              </p>
              <PendingLine pending={pending} words="Saving the bank file format setting" />
            </form>
          )}
        </div>
      </ActionDialog>
    </Panel>
  );
}
