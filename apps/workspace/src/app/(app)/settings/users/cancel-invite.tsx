'use client';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Icon } from '@/components/ui/icon';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';

import { cancelInviteAction } from './actions';

/** Cancels an invitation nobody accepted, after a confirmation dialog. The list refreshes without the person. */
export function CancelInvite({
  userId,
  name,
  label,
}: {
  userId: string;
  /** The person's display name or email, for the dialog text. */
  name: string;
  /** Tells rows apart for screen readers (name and email). */
  label: string;
}) {
  return (
    <ConfirmDialog
      trigger={
        <Tooltip content="Cancel invitation" align="end">
          <Button variant="ghost" size="small" aria-label={`Cancel invitation for ${label}`}>
            <Icon name="x-circle" size={20} />
          </Button>
        </Tooltip>
      }
      title="Cancel invitation?"
      description={`${name} won’t be able to use their invitation link. You can invite them again later.`}
      confirmLabel="Cancel invitation"
      cancelLabel="Keep invitation"
      destructive
      onConfirm={async () => {
        try {
          const result = await cancelInviteAction(userId);
          if (result.status === 'ok') {
            toast.success(result.message);
            return true;
          }
          if (result.status === 'error') toast.error(result.message);
        } catch {
          toast.error(
            'Could not confirm the cancellation. Reload the page to see the current list.',
          );
        }
        return false;
      }}
    />
  );
}
