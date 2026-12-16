'use client';

import type { ReviewProjectOptionDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { invitePmAction } from '@/app/(app)/performance/reviews/[id]/actions';
import { initialReviewFormState } from '@/app/(app)/performance/reviews/[id]/_lib/state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Select } from '@/components/ui/field';

export interface InvitePmDialogProps {
  reviewId: string;
  options: readonly ReviewProjectOptionDto[];
}

export function InvitePmDialog(props: InvitePmDialogProps): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(invitePmAction, initialReviewFormState);
  // Close on a successful invite, once per answer, while rendering (never in an effect).
  const [handled, setHandled] = useState(state);
  if (handled !== state) {
    setHandled(state);
    if (state.saved) setOpen(false);
  }

  const availableProjects = props.options.filter((option) => !option.invited);
  if (availableProjects.length === 0) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button variant="secondary">Invite project manager</Button>}
      title="Invite project manager"
      footer={
        <>
          <Button variant="secondary" type="button" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form="invite-pm-form" disabled={pending}>
            Invite
          </Button>
        </>
      }
    >
      <form id="invite-pm-form" noValidate action={formAction}>
        <input type="hidden" name="reviewId" value={props.reviewId} />
        <Field label="Project" error={state.errors.projectId}>
          {(control) => (
            <Select {...control} name="projectId" required>
              <option value="">Choose a project</option>
              {availableProjects.map((option) => (
                <option key={option.projectId} value={option.projectId}>
                  {`${option.projectCode} · ${option.projectName} (${option.projectManager.displayName})`}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      </form>
    </Dialog>
  );
}
