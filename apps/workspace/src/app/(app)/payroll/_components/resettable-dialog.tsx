'use client';

import { useRouter } from 'next/navigation';
import { startTransition, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';

/**
 * Dialog for repeatable payroll setup mutations: stays open on success so the user sees the
 * confirmation and clicks Done, then refreshes server data and calls `onDoneClose` so the next open
 * mounts a fresh form state and idempotency key.
 */
export function ResettableDialog({
  triggerLabel,
  triggerVariant = 'secondary',
  title,
  intro,
  formId,
  submitLabel,
  pending,
  done,
  onDoneClose,
  children,
}: {
  triggerLabel: string;
  triggerVariant?: 'primary' | 'secondary';
  title: string;
  intro: ReactNode;
  formId: string;
  submitLabel: string;
  pending: boolean;
  done: boolean;
  onDoneClose: () => void;
  children: ReactNode;
}) {
  const router = useRouter();
  return (
    <Dialog
      trigger={<Button variant={triggerVariant}>{triggerLabel}</Button>}
      title={title}
      description={intro}
      locked={pending}
      onOpenChange={(open) => {
        if (!open && done) {
          onDoneClose();
          startTransition(() => router.refresh());
        }
      }}
      footer={
        done ? (
          <DialogClose asChild>
            <Button>Done</Button>
          </DialogClose>
        ) : (
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" form={formId} disabled={pending} aria-busy={pending || undefined}>
              {submitLabel}
            </Button>
          </>
        )
      }
    >
      {children}
    </Dialog>
  );
}
