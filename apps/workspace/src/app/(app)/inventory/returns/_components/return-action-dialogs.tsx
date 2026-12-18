'use client';

import { kathmanduDateString } from '@bos/locale';
import { useRouter } from 'next/navigation';
import { useState, type JSX } from 'react';

import { ActionProblem, newKey } from '@/components/supply/action-problem';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { cancelReturnAction, type ReturnActionState } from '../actions';

export function useReturnAction() {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  async function run(
    action: (key: string) => Promise<ReturnActionState>,
    setProblem: (state: ReturnActionState | null) => void,
    onSuccess?: () => void,
  ): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    setProblem(null);
    try {
      const result = await action(newKey());
      if (result.done) {
        setProblem(null);
        onSuccess?.();
        toast.success(result.done);
        router.refresh();
        return true;
      }
      setProblem(result);
      return false;
    } catch {
      setProblem({ key: newKey(), error: 'The server did not respond. Try again.' });
      return false;
    } finally {
      setPending(false);
    }
  }

  return { pending, run, reload: () => router.refresh() };
}

export function DateActionDialog({
  formId,
  triggerLabel,
  title,
  fieldName,
  fieldLabel,
  description,
  submitLabel,
  pendingLabel,
  pending,
  run,
  reload,
  onSubmit,
}: {
  formId: string;
  triggerLabel: string;
  title: string;
  fieldName: string;
  fieldLabel: string;
  description: string;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  run: ReturnType<typeof useReturnAction>['run'];
  reload: () => void;
  onSubmit: (date: string, key: string) => Promise<ReturnActionState>;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(() => kathmanduDateString(new Date()));
  const [problem, setProblem] = useState<ReturnActionState | null>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setProblem(null);
      }}
      trigger={<Button disabled={pending}>{triggerLabel}</Button>}
      title={title}
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Keep it
            </Button>
          </DialogClose>
          <Button type="submit" form={formId} disabled={pending} aria-busy={pending || undefined}>
            {pending ? pendingLabel : submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            (key) => onSubmit(date, key),
            setProblem,
            () => setOpen(false),
          );
        }}
      >
        <Field label={fieldLabel}>
          {(control) => (
            <DatePicker
              {...control}
              name={fieldName}
              value={date}
              onChange={setDate}
              validation="aria"
              required
            />
          )}
        </Field>
        <p>{description}</p>
        <ActionProblem state={problem} onReload={reload} />
      </form>
    </Dialog>
  );
}

export function CancelReturnDialog({
  returnId,
  version,
  formId,
  pending,
  run,
  reload,
}: {
  returnId: string;
  version: number;
  formId: string;
  pending: boolean;
  run: ReturnType<typeof useReturnAction>['run'];
  reload: () => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<ReturnActionState | null>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setProblem(null);
      }}
      trigger={
        <Button variant="secondary" disabled={pending}>
          Cancel
        </Button>
      }
      title="Cancel this return?"
      tone="destructive"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Keep it
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            variant="secondary"
            disabled={pending}
            aria-busy={pending || undefined}
          >
            {pending ? 'Cancelling…' : 'Cancel return'}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            (key) => cancelReturnAction(returnId, version, reason, key),
            setProblem,
            () => setOpen(false),
          );
        }}
      >
        <Field label="Reason">
          {(control) => (
            <Textarea
              {...control}
              name="reason"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
              required
            />
          )}
        </Field>
        <ActionProblem state={problem} onReload={reload} />
      </form>
    </Dialog>
  );
}
