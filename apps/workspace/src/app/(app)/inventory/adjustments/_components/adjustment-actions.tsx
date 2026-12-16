'use client';

import { useRouter } from 'next/navigation';
import { useState, type JSX } from 'react';

import type { StockAdjustmentView } from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';

import {
  discardAdjustmentAction,
  submitAdjustmentAction,
  type AdjustmentFormState,
} from '../actions';
import { ADJUSTMENTS_PATH } from '../_lib/model';

export interface AdjustmentActionsProps {
  id: string;
  version: number;
  can: StockAdjustmentView['can'];
  hasFiles: boolean;
  idempotencyKey: string;
}

function commandForm(id: string, version: number, key: string): FormData {
  const form = new FormData();
  form.set('adjustmentId', id);
  form.set('expectedVersion', String(version));
  form.set('idempotencyKey', key);
  return form;
}

/** Submit, discard and edit controls of a draft stock adjustment. */
export function AdjustmentActions({
  id,
  version,
  can,
  hasFiles,
  idempotencyKey,
}: AdjustmentActionsProps): JSX.Element {
  const router = useRouter();
  const [submitKey, setSubmitKey] = useState(`${idempotencyKey}:submit`);
  const [discardKey, setDiscardKey] = useState(`${idempotencyKey}:discard`);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    setPending(true);
    setProblem(null);
    try {
      const result: AdjustmentFormState = await submitAdjustmentAction(
        { key: submitKey },
        commandForm(id, version, submitKey),
      );
      setSubmitKey(result.key);
      if (result.error) setProblem(result.error);
      else router.refresh();
    } catch {
      setProblem('The server did not respond. Try again.');
    } finally {
      setPending(false);
    }
  }

  async function discard(): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    setProblem(null);
    try {
      const result: AdjustmentFormState = await discardAdjustmentAction(
        { key: discardKey },
        commandForm(id, version, discardKey),
      );
      setDiscardKey(result.key);
      if (result.error) {
        setProblem(result.error);
        return false;
      }
      router.refresh();
      return true;
    } catch {
      setProblem('The server did not respond. Try again.');
      return false;
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      {problem !== null ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {can.edit ? (
        <>
          <Button
            disabled={pending || undefined}
            disabledReason={!hasFiles ? 'Add at least one file before you submit' : undefined}
            onClick={() => void submit()}
          >
            Submit for approval
          </Button>
          <LinkButton
            variant="secondary"
            href={`${ADJUSTMENTS_PATH}/new?edit=${encodeURIComponent(id)}`}
          >
            Edit
          </LinkButton>
        </>
      ) : null}
      {can.discard ? (
        <ConfirmDialog
          trigger={
            <Button variant="secondary" disabled={pending}>
              Discard
            </Button>
          }
          title="Discard this adjustment?"
          description="It cannot be submitted after this."
          confirmLabel="Discard"
          destructive
          onConfirm={discard}
        />
      ) : null}
    </>
  );
}
