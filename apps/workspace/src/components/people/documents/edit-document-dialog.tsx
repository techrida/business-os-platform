'use client';

import type {
  EmployeeDocumentDto,
  EmployeeDocumentTypeDto,
  EmployeeDocumentVisibility,
} from '@bos/contracts';
import { useActionState, useEffect, useId, useRef, useState, type RefObject } from 'react';

import { IDLE, type ActionState } from '@/app/(app)/settings/action-state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Select } from '@/components/ui/field';
import type { SelectHandle } from '@/components/ui/select';
import { Stack } from '@/components/ui/stack';
import { toast } from '@/components/ui/toast';

import { updateDocumentAction } from './actions';
import { EMPLOYEE_DOCUMENT_VISIBILITY_LABELS } from './labels';

// The Edit dialog of an employee's Documents tab (P7 unit H07): type, visibility and dates of one file, without the
// bytes. A type's default visibility fills in only when the caller has not chosen one; a type filed HR only by default
// is never turned into Shared just because the caller may not file restricted documents.

const PICK_VISIBILITY = 'Choose who can see this file';
const RESTRICTED_DEFAULT = 'This type is filed HR only by default. Choose who can see this file.';

export interface EditDocumentDialogProps {
  employeeId: string;
  document: EmployeeDocumentDto;
  types: readonly EmployeeDocumentTypeDto[];
  /** May file an HR-only document. Without it the HR-only choice is not offered. */
  canRestricted: boolean;
}

function defaultVisibilityFor(
  type: EmployeeDocumentTypeDto | undefined,
  canRestricted: boolean,
): EmployeeDocumentVisibility | '' {
  if (!type) return '';
  if (type.defaultVisibility === 'hr_only' && !canRestricted) return '';
  return type.defaultVisibility;
}

/** Active types, plus the document's own type when it has been retired, so its current filing stays visible. */
function optionTypesOf(
  types: readonly EmployeeDocumentTypeDto[],
  currentId: string,
): readonly EmployeeDocumentTypeDto[] {
  return types.filter((type) => type.status === 'active' || type.id === currentId);
}

export function EditDocumentDialog({
  employeeId,
  document,
  types,
  canRestricted,
}: EditDocumentDialogProps) {
  const [generation, setGeneration] = useState<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <Button
        ref={triggerRef}
        variant="secondary"
        size="small"
        aria-haspopup="dialog"
        aria-expanded={generation !== null}
        onClick={() => setGeneration((current) => (current ?? 0) + 1)}
      >
        Edit
      </Button>
      {generation !== null ? (
        <EditDocumentForm
          key={generation}
          employeeId={employeeId}
          document={document}
          types={types}
          canRestricted={canRestricted}
          returnFocusTo={triggerRef}
          onClose={() => setGeneration(null)}
        />
      ) : null}
    </>
  );
}

function EditDocumentForm({
  employeeId,
  document,
  types,
  canRestricted,
  returnFocusTo,
  onClose,
}: EditDocumentDialogProps & {
  returnFocusTo: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const [state, formAction, pending] = useActionState(updateDocumentAction, IDLE);
  const options = optionTypesOf(types, document.docTypeId);
  const [docTypeId, setDocTypeId] = useState(document.docTypeId);
  const [visibility, setVisibility] = useState<EmployeeDocumentVisibility | ''>(
    document.visibility,
  );
  const [visibilityTouched, setVisibilityTouched] = useState(false);
  const [issuedOn, setIssuedOn] = useState(document.issuedOn ?? '');
  const [expiresOn, setExpiresOn] = useState(document.expiresOn ?? '');
  const formId = useId();
  const visibilityRef = useRef<SelectHandle>(null);
  const announced = useRef<ActionState | null>(null);
  const chosenType = options.find((type) => type.id === docTypeId);

  useEffect(() => {
    if (pending || state.status === 'idle' || announced.current === state) return;
    announced.current = state;
    if (state.status === 'ok') {
      toast.success(state.message);
      onClose();
    } else {
      toast.error(state.message);
    }
  }, [state, pending, onClose]);

  function chooseType(nextId: string) {
    setDocTypeId(nextId);
    const next = options.find((type) => type.id === nextId);
    if (!next) return;
    if (!next.tracksExpiry) setExpiresOn('');
    // An explicit choice wins; otherwise the new type's default fills in, or clears itself when it is not allowed.
    if (!visibilityTouched) setVisibility(defaultVisibilityFor(next, canRestricted));
  }

  function chooseVisibility(next: string) {
    setVisibility(next === 'hr_only' || next === 'shared_with_employee' ? next : '');
    setVisibilityTouched(true);
  }

  const visibilityOptions = [
    {
      value: 'shared_with_employee',
      label: EMPLOYEE_DOCUMENT_VISIBILITY_LABELS.shared_with_employee,
    },
    ...(canRestricted
      ? [{ value: 'hr_only', label: EMPLOYEE_DOCUMENT_VISIBILITY_LABELS.hr_only }]
      : []),
  ];
  const blockReason = visibility === '' ? `${PICK_VISIBILITY}.` : undefined;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Edit document"
      size="medium"
      locked={pending}
      closeOnOutsideClick={false}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        returnFocusTo.current?.focus();
      }}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            disabled={pending}
            disabledReason={pending ? undefined : blockReason}
            aria-busy={pending || undefined}
          >
            {pending ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        action={formAction}
        noValidate
        aria-label="Edit document"
        aria-busy={pending || undefined}
      >
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="docId" value={document.id} />
        <input type="hidden" name="expectedVersion" value={String(document.version)} />
        <Stack gap="medium">
          {state.status === 'error' ? (
            <Alert tone="error" role="alert">
              {state.message}
            </Alert>
          ) : null}

          <Field label="Type">
            {(control) => (
              <Select
                {...control}
                name="docTypeId"
                value={docTypeId}
                onChange={(event) => chooseType(event.target.value)}
                options={options.map((type) => ({
                  value: type.id,
                  label:
                    type.status === 'retired' && type.id === document.docTypeId
                      ? `${type.name} (retired)`
                      : type.name,
                }))}
                disabled={pending}
              />
            )}
          </Field>

          <Field
            label="Visibility"
            hint={
              chosenType?.defaultVisibility === 'hr_only' && !canRestricted
                ? RESTRICTED_DEFAULT
                : undefined
            }
          >
            {(control) => (
              <Select
                {...control}
                ref={visibilityRef}
                name="visibility"
                value={visibility}
                onChange={(event) => chooseVisibility(event.target.value)}
                required
                options={[{ value: '', label: PICK_VISIBILITY }, ...visibilityOptions]}
                disabled={pending}
              />
            )}
          </Field>

          <Field label="Issued" optional>
            {(control) => (
              <DatePicker
                {...control}
                name="issuedOn"
                value={issuedOn}
                onChange={setIssuedOn}
                validation="aria"
                disabled={pending}
              />
            )}
          </Field>

          {chosenType?.tracksExpiry ? (
            <Field label="Expires" optional>
              {(control) => (
                <DatePicker
                  {...control}
                  name="expiresOn"
                  value={expiresOn}
                  onChange={setExpiresOn}
                  validation="aria"
                  disabled={pending}
                />
              )}
            </Field>
          ) : null}
        </Stack>
      </form>
    </Dialog>
  );
}
