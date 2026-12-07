'use client';

import { terminateContractAction } from '../[id]/actions';
import { ReasonDialog, type ReasonDialogProps } from './reason-dialog';

/** Terminate: the contract ends now, with a reason that stays on the record. */
export function TerminateDialog(props: ReasonDialogProps) {
  return (
    <ReasonDialog
      {...props}
      action={terminateContractAction}
      label="Terminate"
      title={`Terminate ${props.number}?`}
      intro="The contract ends now and cannot be revised afterwards."
      field="Reason"
      doneText="Terminated. Close this to see the new status."
      pendingWords="Ending the contract"
    />
  );
}
