'use client';

import { useActionState, useId, useState } from 'react';

import type { IntegrationAdapterInfoDto } from '@bos/contracts';

import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { IDLE, type ActionState } from '../../action-state';
import { FormStatus } from '../../ui';
import { AsyncActionButton, ConfirmedActionButton } from '../_components/action-buttons';
import area from '../integrations.module.css';
import {
  addConnectionAction,
  disableConnectionAction,
  retryCallAction,
  testConnectionAction,
} from './actions';
import {
  CONNECTION_NAME_MAX,
  CREDENTIALS_HINT,
  DISABLE_EXPLAINED,
  NO_ADAPTERS,
  RETRY_EXPLAINED,
  SETTINGS_HINT,
} from './copy';

/** The header button that opens the add dialog. Every opening mounts a fresh dialog with a new form key. */
export function AddConnectionButton({
  adapters,
}: {
  adapters: readonly IntegrationAdapterInfoDto[];
}) {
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
        Add connection
      </Button>
      {open ? (
        <AddConnectionDialog
          adapters={adapters}
          idempotencyKey={formKey}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** Add, then close: nothing secret comes back, so there is no show-once view. */
function AddConnectionDialog({
  adapters,
  idempotencyKey,
  onClose,
}: {
  adapters: readonly IntegrationAdapterInfoDto[];
  idempotencyKey: string;
  onClose: () => void;
}) {
  const formId = useId();
  const [adapterKey, setAdapterKey] = useState(adapters[0]?.key ?? '');
  const [name, setName] = useState('');
  const [config, setConfig] = useState('{}');
  const [credentials, setCredentials] = useState('');
  const chosen = adapters.find((a) => a.key === adapterKey);
  // A saved connection closes the dialog, which unmounts its FormStatus, so the success toast is raised here.
  const [state, formAction, pending] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const next = await addConnectionAction(previous, formData);
      if (next.status === 'ok') {
        toast.success(next.message);
        onClose();
      } else if (next.status === 'error') {
        // The action never returns credentials; the box starts empty again on a refused save.
        setCredentials('');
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
      title="Add connection"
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
          <Button
            type="submit"
            form={formId}
            disabled={pending || adapters.length === 0}
            aria-busy={pending || undefined}
          >
            Add
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction} className={area.dialogForm}>
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        {adapters.length === 0 ? (
          <p>{NO_ADAPTERS}</p>
        ) : (
          <>
            <Field label="Service" error={state.fieldErrors?.adapterKey}>
              {(control) => (
                <Select
                  name="adapterKey"
                  value={adapterKey}
                  onChange={(e) => setAdapterKey(e.currentTarget.value)}
                  options={adapters.map((a) => ({ value: a.key, label: a.key }))}
                  {...control}
                />
              )}
            </Field>
            <Field
              label="Name"
              hint="For example: E-signature provider."
              error={state.fieldErrors?.name}
            >
              {(control) => (
                <Input
                  name="name"
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                  autoComplete="off"
                  required
                  maxLength={CONNECTION_NAME_MAX}
                  {...control}
                />
              )}
            </Field>
            <Field label="Settings" hint={SETTINGS_HINT} error={state.fieldErrors?.config}>
              {(control) => (
                <Textarea
                  name="config"
                  rows={4}
                  spellCheck={false}
                  value={config}
                  onChange={(e) => setConfig(e.currentTarget.value)}
                  {...control}
                />
              )}
            </Field>
            {chosen?.hasCredentials === true ? (
              <Field
                label="Credentials"
                hint={CREDENTIALS_HINT}
                error={state.fieldErrors?.credentials}
              >
                {(control) => (
                  <Textarea
                    name="credentials"
                    rows={3}
                    spellCheck={false}
                    autoComplete="off"
                    value={credentials}
                    onChange={(e) => setCredentials(e.currentTarget.value)}
                    {...control}
                  />
                )}
              </Field>
            ) : null}
          </>
        )}
        <FormStatus state={state} pending={pending} successToast={false} />
      </form>
    </Dialog>
  );
}

/** Test for one connection: the answer arrives in a toast; nothing on the page waits for it. */
export function TestConnectionButton({ id, name }: { id: string; name: string }) {
  return (
    <AsyncActionButton
      label="Test connection"
      ariaLabel={`Test connection ${name}`}
      errorTitle="Connection test"
      action={() => testConnectionAction(id)}
    />
  );
}

/** Disable for one connection: asks first, then reports the result in a toast. */
export function DisableConnectionButton({
  id,
  name,
  version,
}: {
  id: string;
  name: string;
  version: number;
}) {
  return (
    <ConfirmedActionButton
      label="Disable"
      ariaLabel={`Disable ${name}`}
      title={`Disable ${name}?`}
      description={DISABLE_EXPLAINED}
      confirmLabel="Disable connection"
      errorTitle="Could not disable the connection"
      destructive
      action={(key) => disableConnectionAction(id, version, key)}
    />
  );
}

/** Retry for one failed call: asks first, then reports the result in a toast. */
export function RetryCallButton({
  connectionId,
  callId,
  label,
}: {
  connectionId: string;
  callId: string;
  label: string;
}) {
  return (
    <ConfirmedActionButton
      label="Retry"
      ariaLabel={`Retry ${label}`}
      title="Retry this call?"
      description={RETRY_EXPLAINED}
      confirmLabel="Retry call"
      errorTitle="Could not retry the call"
      action={(key) => retryCallAction(connectionId, callId, key)}
    />
  );
}
