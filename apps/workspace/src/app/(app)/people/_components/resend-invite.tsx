'use client';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';

import { resendEmployeeInviteAction } from '../actions';

export function ResendEmployeeInvite({
  employeeId,
  userId,
  label,
  email,
}: {
  employeeId: string;
  userId: string;
  label: string;
  email: string | null;
}) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="secondary" size="small" aria-label={`Resend invite to ${label}`}>
          Resend invite
        </Button>
      }
      title="Resend invitation email?"
      description={
        email === null
          ? `An invitation email will be sent to ${label}.`
          : `An invitation email will be sent to ${email}.`
      }
      confirmLabel="Send email"
      onConfirm={async () => {
        try {
          const result = await resendEmployeeInviteAction(employeeId, userId);
          if (result.status === 'ok') {
            toast.success(result.message);
            return true;
          }
          if (result.status === 'error') toast.error(result.message);
        } catch {
          toast.error('Could not confirm the invitation email request.');
        }
        return false;
      }}
    />
  );
}
