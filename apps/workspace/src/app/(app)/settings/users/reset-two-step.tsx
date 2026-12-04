'use client';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Icon } from '@/components/ui/icon';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';

import { resetTwoStepAction } from './actions';

/** Removes a person's authenticators after a confirmation dialog; they set up a new one at their next sign-in. */
export function ResetTwoStep({
  userId,
  name,
  label,
}: {
  userId: string;
  /** The person's display name, for the dialog text. */
  name: string;
  /** Tells rows apart for screen readers (name and email). */
  label: string;
}) {
  return (
    <ConfirmDialog
      trigger={
        <Tooltip content="Reset two-step sign-in">
          <Button variant="ghost" size="small" aria-label={`Reset two-step sign-in for ${label}`}>
            <Icon name="shield-check" size={20} />
          </Button>
        </Tooltip>
      }
      title="Reset two-step sign-in?"
      description={`${name}’s authenticator app, passkeys and security keys will be removed and they will be signed out. They will set up a new authenticator the next time they sign in.`}
      confirmLabel="Reset"
      destructive
      onConfirm={async () => {
        try {
          const result = await resetTwoStepAction(userId);
          if (result.status === 'ok') {
            toast.success(result.message);
            return true;
          }
          if (result.status === 'error') toast.error(result.message);
        } catch {
          toast.error('Could not confirm the two-step sign-in reset.');
        }
        return false;
      }}
    />
  );
}
