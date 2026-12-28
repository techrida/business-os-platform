'use client';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Icon } from '@/components/ui/icon';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';

import { resendInviteAction } from './actions';

export function ResendInvite({
  userId,
  label,
  email,
}: {
  userId: string;
  label: string;
  email: string;
}) {
  return (
    <ConfirmDialog
      trigger={
        <Tooltip content="Resend invitation email">
          <Button variant="ghost" size="small" aria-label={`Resend invitation email to ${label}`}>
            <Icon name="mail" size={20} />
          </Button>
        </Tooltip>
      }
      title="Resend invitation email?"
      description={`An invitation email will be sent to ${email}.`}
      confirmLabel="Send email"
      onConfirm={async () => {
        try {
          const result = await resendInviteAction(userId);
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
