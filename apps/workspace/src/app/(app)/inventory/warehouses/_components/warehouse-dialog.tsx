'use client';

import { isCountryCode, type CountryCode, type WarehouseView } from '@bos/contracts';
import { usePathname } from 'next/navigation';
import { useActionState, useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { CountrySelect } from '@/components/ui/country-select';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';

import { IDLE, type ActionState } from '../../../settings/action-state';
import { FormStatus } from '../../../settings/ui';
import { createWarehouseAction, retireWarehouseAction, updateWarehouseAction } from '../actions';
import {
  ADDRESS_CITY_MAX,
  ADDRESS_LINE_MAX,
  DEFAULT_CANNOT_RETIRE,
  RETIRE_WAREHOUSE_TEXT,
  WAREHOUSE_CODE_MAX,
  WAREHOUSE_NAME_MAX,
} from '../copy';
import local from '../warehouses.module.css';

type EditableWarehouse = Pick<
  WarehouseView,
  'id' | 'code' | 'name' | 'address' | 'isDefault' | 'version'
>;

type WarehouseDialogProps = { mode: 'create' } | { mode: 'edit'; warehouse: EditableWarehouse };

/**
 * Add warehouse (the page's primary button) or Edit (on the detail page). Each opening makes its own
 * Idempotency-Key in the click and mounts a fresh dialog, so the fields start from the stored values.
 */
export function WarehouseDialog(props: WarehouseDialogProps) {
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState('');
  const start = () => {
    setFormKey(crypto.randomUUID());
    setOpen(true);
  };
  return (
    <>
      {props.mode === 'create' ? (
        <Button onClick={start}>Add warehouse</Button>
      ) : (
        <Button variant="secondary" onClick={start}>
          Edit
        </Button>
      )}
      {open ? (
        <WarehouseForm {...props} idempotencyKey={formKey} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function WarehouseForm(
  props: WarehouseDialogProps & { idempotencyKey: string; onClose: () => void },
) {
  const { idempotencyKey, onClose } = props;
  const editing = props.mode === 'edit' ? props.warehouse : null;
  const formId = useId();
  const pathname = usePathname();
  const stored = editing?.address ?? null;
  const [country, setCountry] = useState<CountryCode>(
    stored && isCountryCode(stored.country) ? stored.country : 'NP',
  );
  // Held in state: React resets the form after each action, and a refused save must keep the tick.
  const [makeDefault, setMakeDefault] = useState(false);
  // A saved warehouse closes the dialog, which unmounts its FormStatus, so the success toast is raised here.
  const [state, formAction, pending] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const next = await (editing ? updateWarehouseAction : createWarehouseAction)(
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
      title={editing ? 'Edit warehouse' : 'Add warehouse'}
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
            {editing ? 'Save changes' : 'Save warehouse'}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction} className={local.dialogForm}>
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        {editing ? (
          <>
            <input type="hidden" name="id" value={editing.id} />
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
        <Field label="Address" optional error={state.fieldErrors?.line}>
          {(control) => (
            <Textarea
              name="line"
              rows={2}
              defaultValue={kept('line', stored?.line ?? '')}
              autoComplete="street-address"
              maxLength={ADDRESS_LINE_MAX}
              {...control}
            />
          )}
        </Field>
        <Field label="City" optional error={state.fieldErrors?.city}>
          {(control) => (
            <Input
              name="city"
              defaultValue={kept('city', stored?.city ?? '')}
              autoComplete="off"
              maxLength={ADDRESS_CITY_MAX}
              {...control}
            />
          )}
        </Field>
        <Field label="Country">
          {(control) => (
            <CountrySelect
              id={control.id}
              aria-labelledby={control['aria-labelledby']}
              aria-describedby={control['aria-describedby']}
              name="country"
              value={country}
              onChange={setCountry}
            />
          )}
        </Field>
        {editing?.isDefault ? null : (
          <label>
            <Checkbox name="isDefault" checked={makeDefault} onCheckedChange={setMakeDefault} />{' '}
            Make this the default warehouse
          </label>
        )}
        <FormStatus state={state} pending={pending} successToast={false} />
        {state.stale ? <a href={pathname ?? ''}>Reload</a> : null}
      </form>
    </Dialog>
  );
}

/**
 * The Idempotency-Key for one status button: made on the first press, kept across presses and failed tries so a
 * double click or a retry changes the row once, and renewed after a change succeeds.
 */
export function useStatusKey() {
  const held = useRef<string | null>(null);
  return {
    current: () => (held.current ??= crypto.randomUUID()),
    renew: () => {
      held.current = null;
    },
  };
}

/** Retire asks first and says what keeps working. The default warehouse cannot be retired, and says why. */
export function RetireWarehouseButton({
  id,
  label,
  expectedVersion,
  isDefault,
}: {
  id: string;
  label: string;
  expectedVersion: number;
  isDefault: boolean;
}) {
  const key = useStatusKey();
  if (isDefault) {
    return (
      <Tooltip content={DEFAULT_CANNOT_RETIRE}>
        <Button variant="secondary" aria-disabled="true" onClick={(e) => e.preventDefault()}>
          Retire
        </Button>
      </Tooltip>
    );
  }
  return (
    <ConfirmDialog
      trigger={<Button variant="secondary">Retire</Button>}
      title={`Retire ${label}?`}
      description={RETIRE_WAREHOUSE_TEXT}
      confirmLabel="Retire warehouse"
      onConfirm={async () => {
        const result = await retireWarehouseAction(id, expectedVersion, key.current());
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
