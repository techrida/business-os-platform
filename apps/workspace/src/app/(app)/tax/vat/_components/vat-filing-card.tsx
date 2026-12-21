'use client';

import { useActionState, useId, useRef, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Panel } from '@/components/ui/panel';

import styles from '../../../payables/payables.module.css';
import { setVatFilingAction } from '../actions';
import type { ActionState } from '../../../procurement/orders/_lib/state';

export function VatFilingCard({
  enabled,
  version,
  idempotencyKey,
}: {
  enabled: boolean;
  version: number | null;
  idempotencyKey: string;
}): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(setVatFilingAction, {
    key: idempotencyKey,
  });
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const triggerLabel = enabled ? 'Switch filing off' : 'Switch filing on';
  return (
    <Panel title="VAT filing">
      <p>{enabled ? 'Filing is on.' : 'Filing is off.'}</p>
      <ActionDialog
        formId={formId}
        pending={pending}
        done={state.done !== undefined}
        refreshOnDone
        triggerLabel={triggerLabel}
        title={triggerLabel}
        intro={
          enabled
            ? 'Switch filing off until the VAT month rule is approved.'
            : 'Switch filing on only after the accountant has approved the VAT month rule.'
        }
        submitLabel={triggerLabel}
      >
        <div ref={wrap}>
          {state.done ? (
            <p role="status">{state.done}</p>
          ) : (
            <form noValidate id={formId} action={formAction} className={styles.form}>
              <input type="hidden" name="enabled" value={enabled ? 'false' : 'true'} />
              <input type="hidden" name="expectedVersion" value={version ?? ''} />
              <input type="hidden" name="idempotencyKey" value={state.key} />
              {state.error ? (
                <Alert ref={summary} tabIndex={-1} tone="error" role="alert">
                  {state.error}
                </Alert>
              ) : null}
              <PendingLine pending={pending} words="Saving the VAT filing setting" />
            </form>
          )}
        </div>
      </ActionDialog>
    </Panel>
  );
}
