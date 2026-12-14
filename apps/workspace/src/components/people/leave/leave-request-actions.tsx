'use client';

import { useState } from 'react';
import type { LeaveRequestDto } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import {
  askToCancelLeaveAction,
  cancelLeaveAction,
  decideLeaveCancelAction,
  paperSeenAction,
} from '@/app/(app)/leave/actions';

export function LeaveRequestActions({
  request,
  today,
  canRequest,
  canDecideCancel,
  canMarkPaper,
}: {
  request: LeaveRequestDto;
  today: string;
  canRequest: boolean;
  canDecideCancel: boolean;
  canMarkPaper: boolean;
}) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [askOpen, setAskOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const run = async (fn: () => Promise<{ ok: boolean; message: string }>) => {
    const result = await fn();
    if (!result.ok) {
      toast.error(result.message);
      return false;
    }
    toast.success(result.message);
    router.refresh();
    return true;
  };
  const buttons = [];
  if (
    (canRequest &&
      ['draft', 'returned', 'submitted', 'manager_approved'].includes(request.status)) ||
    (canRequest && request.status === 'approved' && request.startDate > today)
  ) {
    buttons.push(
      <ConfirmDialog
        key="cancel"
        trigger={<Button variant="secondary">Cancel</Button>}
        title="Cancel this leave request?"
        confirmLabel="Cancel request"
        destructive
        onConfirm={() =>
          run(() => cancelLeaveAction({ id: request.id, expectedVersion: request.version }))
        }
      />,
    );
  }
  if (canRequest && request.status === 'approved' && request.startDate <= today)
    buttons.push(
      <Dialog
        key="ask"
        trigger={<Button variant="secondary">Ask to cancel</Button>}
        title="Ask to cancel leave"
        footer={
          <Button
            disabled={pending || !reason.trim()}
            onClick={() => {
              void (async () => {
                setPending(true);
                if (
                  await run(() =>
                    askToCancelLeaveAction({
                      id: request.id,
                      expectedVersion: request.version,
                      reason,
                    }),
                  )
                )
                  setAskOpen(false);
                setPending(false);
              })();
            }}
          >
            Send
          </Button>
        }
        open={askOpen}
        onOpenChange={setAskOpen}
      >
        <Field label="Reason">
          {(control) => (
            <Textarea
              {...control}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
            />
          )}
        </Field>
      </Dialog>,
    );
  if (canDecideCancel && request.status === 'cancel_requested')
    for (const [decision, label] of [
      ['accept', 'Approve cancellation'],
      ['refuse', 'Refuse cancellation'],
    ] as const)
      buttons.push(
        <ConfirmDialog
          key={decision}
          trigger={<Button variant="secondary">{label}</Button>}
          title={label}
          confirmLabel={label}
          onConfirm={() =>
            run(() =>
              decideLeaveCancelAction({
                id: request.id,
                expectedVersion: request.version,
                decision,
              }),
            )
          }
        />,
      );
  if (
    canMarkPaper &&
    request.evidenceRequired &&
    request.evidenceSeenAt == null &&
    ['submitted', 'manager_approved', 'returned', 'approved'].includes(request.status)
  )
    buttons.push(
      <ConfirmDialog
        key="paper"
        trigger={<Button variant="secondary">Paper seen</Button>}
        title="Mark the paper as seen?"
        description="Only after you have seen the paper itself."
        confirmLabel="Mark as seen"
        onConfirm={() =>
          run(() => paperSeenAction({ id: request.id, expectedVersion: request.version }))
        }
      />,
    );
  return buttons.length ? <div>{buttons}</div> : null;
}
