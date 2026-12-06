'use client';

import { useActionState, useEffect, useId, useRef, useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { IDLE, type ActionState } from '../action-state';
import { FormStatus } from '../ui';
import {
  changeCostCentreActiveAction,
  createCostCentreAction,
  renameCostCentreAction,
} from './actions';
import { COST_CENTRE_CODE_MAX, COST_CENTRE_NAME_MAX, DEACTIVATE_KEEPS_WORKING } from './copy';
import local from './cost-centres.module.css';

// ---------------------------------------------------------------------------------------------
// New cost centre
// ---------------------------------------------------------------------------------------------

/**
 * The page's primary button. Each opening makes its own Idempotency-Key (in the click, never in the server
 * render) and mounts a fresh dialog, so the fields start empty and no earlier error shows.
 */
export function NewCostCentreButton() {
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState('');
  return (
    <>
      <Button
        onClick={() => {
          setFormKey(crypto.randomUUID());
          setOpen(true);
        }}
      >
        New cost centre
      </Button>
      {open ? (
        <NewCostCentreDialog idempotencyKey={formKey} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function NewCostCentreDialog({
  idempotencyKey,
  onClose,
}: {
  idempotencyKey: string;
  onClose: () => void;
}) {
  const formId = useId();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  // A saved cost centre closes the dialog, which unmounts its FormStatus, so the success toast is raised here.
  const [state, formAction, pending] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const next = await createCostCentreAction(previous, formData);
      if (next.status === 'ok') {
        toast.success(next.message);
        onClose();
      }
      return next;
    },
    IDLE,
  );

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="New cost centre"
      size="small"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" form={formId} disabled={pending} aria-busy={pending || undefined}>
            Create
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction} className={local.dialogForm}>
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <Field label="Code" hint="Fixed once added." error={state.fieldErrors?.code}>
          {(control) => (
            <Input
              name="code"
              value={code}
              onChange={(event) => setCode(event.currentTarget.value)}
              autoComplete="off"
              required
              maxLength={COST_CENTRE_CODE_MAX}
              {...control}
            />
          )}
        </Field>
        <Field label="Name" error={state.fieldErrors?.name}>
          {(control) => (
            <Input
              name="name"
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              autoComplete="off"
              required
              maxLength={COST_CENTRE_NAME_MAX}
              {...control}
            />
          )}
        </Field>
        <FormStatus state={state} pending={pending} successToast={false} />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Inline rename
// ---------------------------------------------------------------------------------------------

/**
 * The row's name with a Rename button. Renaming swaps in a one-field form in the same cell; Escape or
 * Cancel puts the name back and returns focus to the Rename button.
 */
export function RenameableCostCentreName({
  id,
  code,
  name,
}: {
  id: string;
  code: string;
  name: string;
}) {
  const [editing, setEditing] = useState(false);
  // One key per time the form is opened (made in the click, never in the server render): a double click on Save
  // renames once. The form closes on success, so the next opening gets its own key.
  const [renameKey, setRenameKey] = useState('');
  // A saved name closes the form, which unmounts its FormStatus, so the success toast is raised here.
  const [state, formAction, pending] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const next = await renameCostCentreAction(previous, formData);
      if (next.status === 'ok') {
        toast.success(next.message);
        close();
      }
      return next;
    },
    IDLE,
  );
  const renameButton = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const label = `${code} ${name}`;

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  function close() {
    setEditing(false);
    requestAnimationFrame(() => renameButton.current?.focus());
  }

  if (!editing) {
    return (
      <span className={local.nameCell}>
        <span>{name}</span>
        <Button
          ref={renameButton}
          type="button"
          variant="tertiary"
          size="small"
          aria-label={`Rename ${label}`}
          onClick={() => {
            setRenameKey(crypto.randomUUID());
            setEditing(true);
          }}
        >
          Rename
        </Button>
      </span>
    );
  }

  const kept = state.status === 'error' ? (state.fields?.name ?? name) : name;
  return (
    <form
      noValidate
      action={formAction}
      className={local.renameForm}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      }}
    >
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="idempotencyKey" value={renameKey} />
      <Field label={`New name for ${label}`} error={state.fieldErrors?.name}>
        {(control) => (
          <Input
            ref={input}
            name="name"
            autoComplete="off"
            required
            maxLength={COST_CENTRE_NAME_MAX}
            defaultValue={kept}
            {...control}
          />
        )}
      </Field>
      <div className={local.renameActions}>
        <Button type="submit" size="small" disabled={pending}>
          Save name
        </Button>
        <Button type="button" size="small" variant="secondary" disabled={pending} onClick={close}>
          Cancel
        </Button>
      </div>
      <FormStatus state={state} pending={pending} successToast={false} />
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Deactivate and activate
// ---------------------------------------------------------------------------------------------

/**
 * The Idempotency-Key for one status button: made on the first press, kept across presses and failed tries so a
 * double click or a retry changes the cost centre once, and renewed after a change succeeds.
 */
function useStatusKey() {
  const held = useRef<string | null>(null);
  return {
    current: () => (held.current ??= crypto.randomUUID()),
    renew: () => {
      held.current = null;
    },
  };
}

/** Deactivate asks first and says what keeps working; nothing is ever deleted. */
export function DeactivateButton({ id, label }: { id: string; label: string }) {
  const key = useStatusKey();
  return (
    <ConfirmDialog
      trigger={
        <Button type="button" variant="secondary" size="small" aria-label={`Deactivate ${label}`}>
          Deactivate
        </Button>
      }
      title={`Deactivate ${label}?`}
      description={DEACTIVATE_KEEPS_WORKING}
      confirmLabel="Deactivate cost centre"
      onConfirm={async () => {
        const result = await changeCostCentreActiveAction(id, false, key.current());
        if (result.status === 'error') {
          toast.error(result.message);
          return false;
        }
        key.renew();
        toast.success(result.message);
        return true;
      }}
    />
  );
}

export function ActivateButton({ id, label }: { id: string; label: string }) {
  const [pending, startTransition] = useTransition();
  const key = useStatusKey();
  return (
    <Button
      type="button"
      variant="secondary"
      size="small"
      aria-label={`Activate ${label}`}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() =>
        startTransition(async () => {
          const result = await changeCostCentreActiveAction(id, true, key.current());
          if (result.status === 'error') toast.error(result.message);
          else {
            key.renew();
            toast.success(result.message);
          }
        })
      }
    >
      Activate
    </Button>
  );
}
