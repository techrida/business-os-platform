'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import type { ActionState } from '../../settings/action-state';
import { IDLE } from '../../settings/action-state';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import { ConfirmDialog } from '@/components/ui/dialog';

export function CommandButton({
  label,
  action,
  fields,
  confirm,
  reason,
}: {
  label: string;
  action: (s: ActionState, f: FormData) => Promise<ActionState>;
  fields: Readonly<Record<string, string>>;
  confirm?: { title: string; body: string };
  reason?: { label: string };
}) {
  const [state, formAction, pending] = useActionState(action, IDLE);
  const [confirmState, setConfirmState] = useState<ActionState>(IDLE);
  const confirmForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.status === 'ok') toast.success(state.message);
  }, [state]);
  const form = (
    <form noValidate action={formAction}>
      {Object.entries(fields).map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      {reason ? (
        <label>
          {reason.label}
          <textarea name="reason" maxLength={500} />
        </label>
      ) : null}
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? 'Saving' : label}
      </Button>
      {state.status === 'error' ? (
        <Alert tone="error" role="alert">
          {state.message}
        </Alert>
      ) : null}
    </form>
  );
  const [confirmPending, setConfirmPending] = useState(false);
  async function runConfirmed() {
    if (!confirmForm.current || confirmPending) return false;
    setConfirmPending(true);
    try {
      const result = await action(confirmState, new FormData(confirmForm.current));
      setConfirmState(result);
      if (result.status === 'error') return false;
      return true;
    } finally {
      setConfirmPending(false);
    }
  }

  useEffect(() => {
    if (confirmState.status === 'ok') toast.success(confirmState.message);
  }, [confirmState]);

  return confirm ? (
    <ConfirmDialog
      trigger={<Button variant="secondary">{label}</Button>}
      title={confirm.title}
      description={confirm.body}
      confirmLabel={label}
      onConfirm={runConfirmed}
    >
      <form ref={confirmForm} noValidate>
        {Object.entries(fields).map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
        {reason ? (
          <label>
            {reason.label}
            <textarea name="reason" maxLength={500} />
          </label>
        ) : null}
        {confirmPending ? <p role="status">Saving</p> : null}
        {confirmState.status === 'error' ? (
          <Alert tone="error" role="alert">
            {confirmState.message}
          </Alert>
        ) : null}
      </form>
    </ConfirmDialog>
  ) : (
    form
  );
}
