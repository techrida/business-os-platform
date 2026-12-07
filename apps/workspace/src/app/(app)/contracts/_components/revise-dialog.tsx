'use client';

import { reviseContractAction } from '../[id]/actions';
import { ReasonDialog, type ReasonDialogProps } from './reason-dialog';

/** Revise: a new draft version made from the current one, with the reason it was needed. */
export function ReviseDialog(props: ReasonDialogProps) {
  return (
    <ReasonDialog
      {...props}
      action={reviseContractAction}
      label="Revise"
      title={`Revise ${props.number}?`}
      intro="A new draft version is made from this one. The current version stays as it is in the history."
      field="Reason for the new version"
      doneText="New version created. Close this to see it."
      pendingWords="Making the new version"
    />
  );
}
