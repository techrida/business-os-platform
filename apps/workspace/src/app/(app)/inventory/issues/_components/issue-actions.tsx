'use client';

import type { StockIssueView, StockIssuePurpose } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import type { ActionState } from '../../../procurement/orders/_lib/state';
import { discardStockIssueAction, postStockIssueAction, reverseStockIssueAction } from '../actions';

const newKey = () => globalThis.crypto.randomUUID();

function purposeCost(purpose: StockIssuePurpose): string {
  if (purpose === 'project') return 'the project';
  if (purpose === 'fixed_asset') return 'fixed assets';
  return 'internal use';
}

function Problem({ state, onReload }: { state: ActionState | undefined; onReload: () => void }) {
  if (!state?.error) return null;
  return (
    <Alert tone="error" role="alert">
      {state.error}
      {state.reload ? (
        <Button type="button" variant="secondary" onClick={onReload}>
          Reload
        </Button>
      ) : null}
    </Alert>
  );
}

export function IssueActions({ view, today }: { view: StockIssueView; today: string }) {
  const router = useRouter();
  const [postOpen, setPostOpen] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [occurredOn, setOccurredOn] = useState(today);
  const [reason, setReason] = useState('');
  const [postKey, setPostKey] = useState(newKey);
  const [discardKey, setDiscardKey] = useState(newKey);
  const [undoKey, setUndoKey] = useState(newKey);
  const [postState, setPostState] = useState<ActionState>();
  const [discardState, setDiscardState] = useState<ActionState>();
  const [undoState, setUndoState] = useState<ActionState>();
  const [postPending, setPostPending] = useState(false);
  const [undoPending, setUndoPending] = useState(false);

  async function post() {
    if (postPending) return false;
    setPostPending(true);
    try {
      const result = await postStockIssueAction(view.id, view.version, occurredOn, postKey);
      setPostKey(result.key);
      if (result.done) {
        toast.success(result.done);
        setPostOpen(false);
        router.refresh();
        return true;
      }
      setPostState(result);
    } catch {
      setPostState({ key: postKey, error: 'The server did not respond. Try again.' });
    } finally {
      setPostPending(false);
    }
    return false;
  }

  async function discard() {
    const result = await discardStockIssueAction(view.id, view.version, discardKey);
    setDiscardKey(result.key);
    if (result.done) {
      setDiscardState(undefined);
      toast.success(result.done);
      router.refresh();
      return true;
    }
    setDiscardState(result);
    return false;
  }

  async function undo() {
    if (undoPending) return false;
    setUndoPending(true);
    try {
      const result = await reverseStockIssueAction(view.id, reason, occurredOn, undoKey);
      setUndoKey(result.key);
      if (result.done) {
        toast.success(result.done);
        setUndoOpen(false);
        if (result.redirectTo) router.push(result.redirectTo);
        else router.refresh();
        return true;
      }
      setUndoState(result);
    } catch {
      setUndoState({ key: undoKey, error: 'The server did not respond. Try again.' });
    } finally {
      setUndoPending(false);
    }
    return false;
  }

  return (
    <>
      {view.can.post ? (
        <Dialog
          trigger={<Button variant="secondary">Post issue</Button>}
          open={postOpen}
          onOpenChange={setPostOpen}
          title="Post this issue?"
          description={`The stock leaves the shelf at its cost and the cost goes to ${purposeCost(view.purpose)}.`}
          locked={postPending}
          closeOnOutsideClick={false}
          footer={
            <>
              <DialogClose asChild>
                <Button variant="secondary" disabled={postPending}>
                  Keep as draft
                </Button>
              </DialogClose>
              <Button
                type="button"
                disabled={postPending}
                aria-busy={postPending || undefined}
                onClick={() => void post()}
              >
                {postPending ? 'Posting…' : 'Post issue'}
              </Button>
            </>
          }
        >
          <Field label="Date" error={postState?.errors?.occurredOn}>
            {(control) => (
              <DatePicker
                {...control}
                name="occurredOn"
                value={occurredOn}
                onChange={setOccurredOn}
                required
              />
            )}
          </Field>
          <Problem state={postState} onReload={() => router.refresh()} />
        </Dialog>
      ) : null}
      {view.can.discard ? (
        <ConfirmDialog
          trigger={<Button variant="secondary">Discard</Button>}
          title="Discard this draft?"
          description="Nothing has left the shelf. The draft is kept in the list as discarded."
          confirmLabel="Discard"
          onConfirm={discard}
        >
          <Problem state={discardState} onReload={() => router.refresh()} />
        </ConfirmDialog>
      ) : null}
      {view.can.reverse ? (
        <Dialog
          trigger={<Button variant="secondary">Undo issue</Button>}
          open={undoOpen}
          onOpenChange={setUndoOpen}
          title="Undo this issue?"
          description={`Every line goes back to the shelf at the cost it left with, and the cost is taken off ${purposeCost(view.purpose)}.`}
          tone="destructive"
          locked={undoPending}
          closeOnOutsideClick={false}
          footer={
            <>
              <DialogClose asChild>
                <Button variant="secondary" disabled={undoPending}>
                  Keep it
                </Button>
              </DialogClose>
              <Button
                type="button"
                disabled={undoPending}
                aria-busy={undoPending || undefined}
                onClick={() => void undo()}
              >
                {undoPending ? 'Undoing…' : 'Undo issue'}
              </Button>
            </>
          }
        >
          <Field label="Reason" error={undoState?.errors?.reason}>
            {(control) => (
              <Textarea
                {...control}
                name="reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
                required
              />
            )}
          </Field>
          <Field label="Date" error={undoState?.errors?.occurredOn}>
            {(control) => (
              <DatePicker
                {...control}
                name="occurredOn"
                value={occurredOn}
                onChange={setOccurredOn}
                required
              />
            )}
          </Field>
          <Problem state={undoState} onReload={() => router.refresh()} />
        </Dialog>
      ) : null}
    </>
  );
}
