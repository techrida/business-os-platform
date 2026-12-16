'use client';

import type { AttendanceCorrectionDto } from '@bos/contracts';
import { useRouter } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { cancelCorrectionAction } from '@/app/(app)/attendance/corrections/actions';

export interface CorrectionActionsProps {
  correction: AttendanceCorrectionDto;
  canRequest: boolean;
}

const CANCELLABLE: ReadonlySet<AttendanceCorrectionDto['status']> = new Set([
  'draft',
  'returned',
  'submitted',
  'manager_approved',
]);

export function CorrectionActions({
  correction,
  canRequest,
}: CorrectionActionsProps): React.JSX.Element | null {
  const router = useRouter();
  if (!canRequest || !CANCELLABLE.has(correction.status)) return null;
  return (
    <ConfirmDialog
      trigger={<Button variant="secondary">Cancel</Button>}
      title="Cancel this correction?"
      confirmLabel="Cancel correction"
      destructive
      onConfirm={async () => {
        const result = await cancelCorrectionAction({
          id: correction.id,
          expectedVersion: correction.version,
        });
        if (result.ok) {
          toast.success(result.message);
          router.refresh();
          return undefined;
        }
        toast.error(result.message);
        return false;
      }}
    />
  );
}
