// The error queue of one committed attendance import (P7 unit H17, section 9e). HR reads each
// unreadable line and records what was decided: resolved (a corrected file will carry it) or ignored.
// An open line offers the two decisions only to a viewer who may import; a handled line is final.
'use client';

import type { AttendanceImportErrorDto } from '@bos/contracts';
import { useActionState, useId, useState } from 'react';

import { handleImportErrorAction } from '@/app/(app)/attendance/imports/actions';
import { IDLE, type ActionState } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Textarea } from '@/components/ui/field';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';

import {
  ATTENDANCE_IMPORT_ERROR_CODE_LABELS,
  ATTENDANCE_IMPORT_ERROR_STATUS_LABELS,
} from '../labels/attendance';
import admin from './attendance-admin.module.css';

export interface ImportErrorQueueProps {
  errors: readonly AttendanceImportErrorDto[];
  canImport: boolean;
}

const STATUS_TONES = {
  open: 'pending',
  resolved: 'success',
  ignored: 'neutral',
} as const;

/**
 * The unreadable lines of a committed import. Each open line carries Resolve and Ignore, in dialogs whose
 * Save sits in the fixed footer; a handled line shows its note and no longer changes.
 */
export function ImportErrorQueue(props: ImportErrorQueueProps): React.JSX.Element {
  if (props.errors.length === 0) {
    return <EmptyState title="No invalid lines" headingLevel={3} />;
  }
  return (
    <Table caption="Error queue">
      <thead>
        <tr>
          <Th align="end">Line</Th>
          <Th>Text</Th>
          <Th>Problem</Th>
          <Th>Status</Th>
          <Th align="end">
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {props.errors.map((error) => (
          <tr key={error.id}>
            <Td align="end">{error.lineNo}</Td>
            <Td>{error.rawLine}</Td>
            <Td>{ATTENDANCE_IMPORT_ERROR_CODE_LABELS[error.errorCode]}</Td>
            <Td>
              <Badge tone={STATUS_TONES[error.status]}>
                {ATTENDANCE_IMPORT_ERROR_STATUS_LABELS[error.status]}
              </Badge>
              {error.status !== 'open' && error.resolutionNote !== null ? (
                <div className={admin.muted}>{error.resolutionNote}</div>
              ) : null}
            </Td>
            <Td align="end" nowrap>
              {error.status === 'open' && props.canImport ? (
                <>
                  <ErrorDecisionDialog error={error} outcome="resolved" />
                  <ErrorDecisionDialog error={error} outcome="ignored" />
                </>
              ) : null}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

/** One Resolve or Ignore dialog for one open line; each owns its own form id for the footer Save. */
function ErrorDecisionDialog({
  error,
  outcome,
}: {
  error: AttendanceImportErrorDto;
  outcome: 'resolved' | 'ignored';
}): React.JSX.Element {
  const formId = useId();
  const [open, setOpen] = useState(false);
  const verb = outcome === 'resolved' ? 'Resolve' : 'Ignore';
  // A saved note closes the dialog; the toast is raised here because the closing form unmounts its
  // FormStatus. A refusal keeps the dialog open with the note and the field errors still shown.
  const [state, formAction, pending] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const next = await handleImportErrorAction(previous, formData);
      if (next.status === 'ok') {
        setOpen(false);
        toast.success(next.message);
      }
      return next;
    },
    IDLE,
  );
  const kept = state.status === 'error' ? state.fields : undefined;
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" aria-label={`${verb} line ${error.lineNo}`}>
          {verb}
        </Button>
      }
      title={`${verb} line ${error.lineNo}`}
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <Button type="submit" form={formId} disabled={pending} aria-busy={pending || undefined}>
          Save
        </Button>
      }
    >
      <form id={formId} noValidate action={formAction}>
        <input type="hidden" name="id" defaultValue={error.id} />
        <input type="hidden" name="expectedVersion" defaultValue={error.version} />
        <input type="hidden" name="outcome" defaultValue={outcome} />
        <Field label="Note" error={state.fieldErrors?.note}>
          {(control) => (
            <Textarea
              {...control}
              name="note"
              rows={4}
              required
              maxLength={1000}
              defaultValue={kept?.note ?? ''}
            />
          )}
        </Field>
        <FormStatus state={state} pending={pending} successToast={false} />
      </form>
    </Dialog>
  );
}
