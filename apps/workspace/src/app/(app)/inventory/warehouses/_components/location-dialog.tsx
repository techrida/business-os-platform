'use client';

import type { WarehouseLocationView } from '@bos/contracts';
import { usePathname } from 'next/navigation';
import { useActionState, useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { IDLE, type ActionState } from '../../../settings/action-state';
import { FormStatus } from '../../../settings/ui';
import { changeLocationStatusAction, createLocationAction, updateLocationAction } from '../actions';
import { WAREHOUSE_CODE_MAX, WAREHOUSE_NAME_MAX } from '../copy';
import local from '../warehouses.module.css';
import { useStatusKey } from './warehouse-dialog';

type LocationDialogProps =
  | { mode: 'create'; warehouseId: string }
  | {
      mode: 'edit';
      warehouseId: string;
      location: Pick<WarehouseLocationView, 'id' | 'code' | 'name' | 'version'>;
    };

/** Add location (detail page header) or a row's Edit. A new location is always a storage location. */
export function LocationDialog(props: LocationDialogProps) {
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState('');
  const start = () => {
    setFormKey(crypto.randomUUID());
    setOpen(true);
  };
  return (
    <>
      {props.mode === 'create' ? (
        <Button variant="secondary" onClick={start}>
          Add location
        </Button>
      ) : (
        <Button
          variant="tertiary"
          size="small"
          aria-label={`Edit ${props.location.code}`}
          onClick={start}
        >
          Edit
        </Button>
      )}
      {open ? (
        <LocationForm {...props} idempotencyKey={formKey} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function LocationForm(
  props: LocationDialogProps & { idempotencyKey: string; onClose: () => void },
) {
  const { idempotencyKey, onClose, warehouseId } = props;
  const editing = props.mode === 'edit' ? props.location : null;
  const formId = useId();
  const pathname = usePathname();
  const [state, formAction, pending] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const next = await (editing ? updateLocationAction : createLocationAction)(
        previous,
        formData,
      );
      if (next.status === 'ok') {
        toast.success(next.message);
        onClose();
      }
      return next;
    },
    IDLE,
  );
  const kept = (name: string, fallback: string) =>
    state.status === 'error' ? (state.fields?.[name] ?? fallback) : fallback;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={editing ? 'Edit location' : 'Add location'}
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
            {editing ? 'Save changes' : 'Save location'}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction} className={local.dialogForm}>
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <input type="hidden" name="warehouseId" value={warehouseId} />
        {editing ? (
          <>
            <input type="hidden" name="locationId" value={editing.id} />
            <input type="hidden" name="expectedVersion" value={editing.version} />
          </>
        ) : (
          <Field label="Code" hint="Fixed once added." error={state.fieldErrors?.code}>
            {(control) => (
              <Input
                name="code"
                defaultValue={kept('code', '')}
                autoComplete="off"
                required
                maxLength={WAREHOUSE_CODE_MAX}
                {...control}
              />
            )}
          </Field>
        )}
        <Field label="Name" error={state.fieldErrors?.name}>
          {(control) => (
            <Input
              name="name"
              defaultValue={kept('name', editing?.name ?? '')}
              autoComplete="off"
              required
              maxLength={WAREHOUSE_NAME_MAX}
              {...control}
            />
          )}
        </Field>
        <FormStatus state={state} pending={pending} successToast={false} />
        {state.stale ? <a href={pathname ?? ''}>Reload</a> : null}
      </form>
    </Dialog>
  );
}

/** Retire (asks first) or Restore for a storage location; quarantine and transit get no button. */
export function LocationStatusButton({
  warehouseId,
  location,
}: {
  warehouseId: string;
  location: Pick<WarehouseLocationView, 'id' | 'code' | 'name' | 'kind' | 'status' | 'version'>;
}) {
  const key = useStatusKey();
  if (location.kind !== 'storage') return null;
  const run = async (status: 'active' | 'retired') => {
    const result = await changeLocationStatusAction(
      warehouseId,
      location.id,
      status,
      location.version,
      key.current(),
    );
    if (result.status === 'error') {
      toast.error(result.message);
      return false;
    }
    key.renew();
    toast.success(result.message);
    return true;
  };
  if (location.status === 'retired') {
    return (
      <Button
        variant="tertiary"
        size="small"
        aria-label={`Restore ${location.code}`}
        onClick={() => void run('active')}
      >
        Restore
      </Button>
    );
  }
  return (
    <ConfirmDialog
      trigger={
        <Button variant="tertiary" size="small" aria-label={`Retire ${location.code}`}>
          Retire
        </Button>
      }
      title={`Retire location ${location.code}?`}
      description="It is no longer offered when stock is received or moved."
      confirmLabel="Retire location"
      onConfirm={() => run('retired')}
    />
  );
}
