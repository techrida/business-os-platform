'use client';

import type { StockCountView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';

import {
  cancelCountAction,
  reviewCountAction,
  startCountAction,
  submitCountAction,
  type CountFormState,
} from '../actions';
import styles from '../counts.module.css';

type CountCan = StockCountView['can'];
type Command = 'start' | 'submit' | 'review' | 'cancel';

export function CountActions({
  id,
  version,
  can,
  idempotencyKey,
}: {
  id: string;
  version: number;
  can: CountCan;
  idempotencyKey: string;
}) {
  const router = useRouter();
  const [keys, setKeys] = useState<Record<Command, string>>({
    start: `${idempotencyKey}:start`,
    submit: `${idempotencyKey}:submit`,
    review: `${idempotencyKey}:review`,
    cancel: `${idempotencyKey}:cancel`,
  });
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function run(command: Command): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    setProblem(null);
    const form = new FormData();
    form.set('countId', id);
    form.set('expectedVersion', String(version));
    form.set('idempotencyKey', keys[command]);
    try {
      let result: CountFormState;
      if (command === 'start') result = await startCountAction({ key: keys.start }, form);
      else if (command === 'submit') result = await submitCountAction({ key: keys.submit }, form);
      else if (command === 'review') result = await reviewCountAction({ key: keys.review }, form);
      else result = await cancelCountAction({ key: keys.cancel }, form);
      setKeys((current) => ({ ...current, [command]: result.key }));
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
      {problem ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      <div className={styles.actions}>
        {can.start ? (
          <Button disabled={pending} onClick={() => void run('start')}>
            Start
          </Button>
        ) : null}
        {can.submit ? (
          <ConfirmDialog
            trigger={<Button disabled={pending}>Submit</Button>}
            title="Submit this count?"
            description="The system quantities are read now and the count can no longer be changed."
            confirmLabel="Submit"
            onConfirm={() => run('submit')}
          />
        ) : null}
        {can.review ? (
          <Button disabled={pending} onClick={() => void run('review')}>
            Review
          </Button>
        ) : null}
        {can.cancel ? (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" disabled={pending}>
                Cancel count
              </Button>
            }
            title="Cancel this count?"
            description="Counted quantities are kept but nothing changes in stock."
            confirmLabel="Cancel count"
            destructive
            onConfirm={() => run('cancel')}
          />
        ) : null}
      </div>
    </>
  );
}
