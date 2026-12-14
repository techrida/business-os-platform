'use client';

import type { EmployeeDocumentDto } from '@bos/contracts';
import { useRouter } from 'next/navigation';

import { IDLE } from '@/app/(app)/settings/action-state';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';

import { removeDocumentAction } from './actions';

// Removes one file from an employee's Documents tab (P7 unit H07). The row goes away for everyone and the bytes stay
// until the employee's retention period ends, so the confirmation says exactly that and promises no immediate erasure.

export interface RemoveDocumentButtonProps {
  employeeId: string;
  document: EmployeeDocumentDto;
}

export function RemoveDocumentButton({ employeeId, document }: RemoveDocumentButtonProps) {
  const router = useRouter();

  async function remove(): Promise<boolean> {
    const form = new FormData();
    form.set('employeeId', employeeId);
    form.set('docId', document.id);
    form.set('expectedVersion', String(document.version));
    const state = await removeDocumentAction(IDLE, form);
    if (state.status === 'ok') {
      toast.success(state.message);
      router.refresh();
      return true;
    }
    toast.error(state.message);
    return false;
  }

  return (
    <ConfirmDialog
      trigger={
        <Button variant="ghost" size="small">
          Remove
        </Button>
      }
      title="Remove document"
      description="The file is no longer shown to anyone. It is deleted for good after the retention period."
      confirmLabel="Remove"
      destructive
      onConfirm={remove}
    />
  );
}
