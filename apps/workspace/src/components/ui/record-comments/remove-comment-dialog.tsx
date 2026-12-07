'use client';

import { useId, useState, type FormEvent } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { removeCommentAction } from './actions';
import type { CommentView } from './model';

const REASON_NEEDED = "Give a reason for removing someone else's comment.";

export function RemoveCommentDialog({
  comment,
  onDone,
}: {
  comment: CommentView;
  onDone: () => void;
}) {
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A live comment the viewer may remove but not edit is someone else's: the viewer is a moderator.
  const needsReason = !comment.canEdit;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = needsReason
      ? ((new FormData(e.currentTarget).get('reason') as string | null) ?? '').trim()
      : undefined;
    if (needsReason && reason === '') {
      setReasonError(REASON_NEEDED);
      return;
    }
    setPending(true);
    setReasonError(null);
    setProblem(null);
    const r = await removeCommentAction({
      id: comment.id,
      reason,
      expectedVersion: comment.version,
      idempotencyKey: key,
    });
    setPending(false);
    if (!r.ok) {
      if (r.fieldError === 'reason') setReasonError(r.message);
      else setProblem(r.message);
      setKey(r.nextKey);
      return;
    }
    setOpen(false);
    toast.success('Comment removed.');
    onDone();
  }

  return (
    <Dialog
      trigger={
        <Button variant="ghost" size="small">
          Remove
        </Button>
      }
      title="Remove comment"
      open={open}
      onOpenChange={setOpen}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <Button type="submit" form={formId} variant="primary" disabled={pending}>
            Remove comment
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={(e) => void submit(e)}>
        {needsReason ? (
          <Field label="Reason" error={reasonError ?? undefined}>
            {(control) => (
              <Textarea name="reason" rows={2} maxLength={1000} required {...control} />
            )}
          </Field>
        ) : (
          <p>The comment text is hidden from everyone. This cannot be undone.</p>
        )}
        {problem ? (
          <Alert tone="error" role="alert">
            {problem}
          </Alert>
        ) : null}
      </form>
    </Dialog>
  );
}
