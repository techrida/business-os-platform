'use client';

import { useActionState, useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { FormStatus } from '../../ui';
import { TokenOnce } from '../_components/token-once';
import area from '../integrations.module.css';
import { createApiClientAction, revokeApiClientAction } from './actions';
import {
  API_CLIENT_NAME_MAX,
  DEFAULT_EXPIRY,
  EXPIRY_CHOICES,
  NO_PERMISSIONS_YET,
  REVOKE_EXPLAINED,
  TOKEN_NOTICE,
} from './copy';
import { CREATE_API_CLIENT_IDLE } from './state';

type Permissions = readonly { key: string; label: string }[];

/** The header button that opens the create dialog. Every opening mounts a fresh dialog with a new form key. */
export function NewApiClientButton({ permissions }: { permissions: Permissions }) {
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
        New API client
      </Button>
      {open ? (
        <NewApiClientDialog
          permissions={permissions}
          idempotencyKey={formKey}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** Create, then (on success) the token shown once. It stays open until Done, the close button or Escape. */
function NewApiClientDialog({
  permissions,
  idempotencyKey,
  onClose,
}: {
  permissions: Permissions;
  idempotencyKey: string;
  onClose: () => void;
}) {
  const formId = useId();
  const [name, setName] = useState('');
  const [expiresIn, setExpiresIn] = useState<string>(DEFAULT_EXPIRY);
  const [ticked, setTicked] = useState<string[]>(() =>
    permissions.length === 1 ? permissions.map((p) => p.key) : [],
  );
  const [state, formAction, pending] = useActionState(
    createApiClientAction,
    CREATE_API_CLIENT_IDLE,
  );
  const onOpenChange = (next: boolean) => {
    if (!next) onClose();
  };

  if (state.status === 'ok' && state.token !== undefined) {
    return (
      <Dialog
        open
        onOpenChange={onOpenChange}
        title={`API client ${state.clientName ?? ''} created`}
        size="small"
        closeOnOutsideClick={false}
        footer={<Button onClick={onClose}>Done</Button>}
      >
        <p className={area.tokenNotice}>{TOKEN_NOTICE}</p>
        <TokenOnce label="token" value={state.token} />
        <dl className={area.createdFacts}>
          <dt>Client id</dt>
          <dd>
            <code data-testid="api-client-id-value">{state.clientId}</code>
          </dd>
          <dt>Token address</dt>
          <dd>
            <code data-testid="api-client-token-url-value">{state.tokenUrl}</code>
          </dd>
          <dt>Scope</dt>
          <dd>
            <code data-testid="api-client-scope-value">{state.scope}</code>
          </dd>
        </dl>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="New API client"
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
            disabled={pending || permissions.length === 0}
            aria-busy={pending || undefined}
          >
            Create
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction} className={area.dialogForm}>
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <Field label="Name" hint="For example: Company website." error={state.fieldErrors?.name}>
          {(control) => (
            <Input
              name="name"
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              autoComplete="off"
              required
              maxLength={API_CLIENT_NAME_MAX}
              {...control}
            />
          )}
        </Field>
        {permissions.length === 0 ? (
          <p>{NO_PERMISSIONS_YET}</p>
        ) : (
          <fieldset className={area.fieldset}>
            <legend className={area.legend}>May do</legend>
            <div className={area.checkGrid}>
              {permissions.map((p) => (
                <label key={p.key} className={area.checkLabel} htmlFor={`${formId}-${p.key}`}>
                  <Checkbox
                    id={`${formId}-${p.key}`}
                    name="permissionKeys"
                    value={p.key}
                    checked={ticked.includes(p.key)}
                    onCheckedChange={(on) =>
                      setTicked(on ? [...ticked, p.key] : ticked.filter((k) => k !== p.key))
                    }
                  />
                  {p.label}
                </label>
              ))}
            </div>
            {state.fieldErrors?.permissionKeys ? (
              <p role="alert">{state.fieldErrors.permissionKeys}</p>
            ) : null}
          </fieldset>
        )}
        <Field label="Expires" error={state.fieldErrors?.expiresIn}>
          {(control) => (
            <Select
              name="expiresIn"
              value={expiresIn}
              onChange={(e) => setExpiresIn(e.currentTarget.value)}
              options={EXPIRY_CHOICES}
              {...control}
            />
          )}
        </Field>
        <FormStatus state={state} pending={pending} successToast={false} />
      </form>
    </Dialog>
  );
}

/** Revoke for one active client: asks first, then reports the result in a toast. */
export function RevokeApiClientButton({ id, name }: { id: string; name: string }) {
  // One key from the first confirm until a revoke succeeds, so a retry after a lost answer writes once.
  const key = useRef<string | null>(null);
  return (
    <ConfirmDialog
      trigger={
        <Button variant="secondary" size="small" aria-label={`Revoke ${name}`}>
          Revoke
        </Button>
      }
      title={`Revoke ${name}?`}
      description={REVOKE_EXPLAINED}
      confirmLabel="Revoke API client"
      destructive
      onConfirm={async () => {
        key.current ??= crypto.randomUUID();
        try {
          const result = await revokeApiClientAction(id, key.current);
          if (result.status === 'ok') {
            toast.success(result.message);
            key.current = null;
            return true;
          }
          toast.error('Could not revoke the API client', { description: result.message });
        } catch {
          // The action never answered (a dropped connection, a server restart): say so, and keep the dialog open.
          toast.error('Could not revoke the API client', {
            description: 'Check your connection and try again.',
          });
        }
        return false;
      }}
    />
  );
}
