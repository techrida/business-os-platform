'use client';

import type { ReorderRuleView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useActionState, useId, useState } from 'react';

import { ItemPicker } from '@/components/supply/item-picker';
import { WarehousePicker } from '@/components/supply/warehouse-picker';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { Select, type SelectOption } from '@/components/ui/select';

import { saveReorderRuleAction, type ReorderFormState } from '../actions';

export interface ReorderRuleDialogProps {
  mode: 'create' | 'edit';
  rule?: ReorderRuleView;
  vendors: { id: string; legalName: string }[];
}

export function ReorderRuleDialog(props: ReorderRuleDialogProps) {
  const [open, setOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const start = () => {
    setIdempotencyKey(crypto.randomUUID());
    setOpen(true);
  };
  return (
    <>
      <Button variant={props.mode === 'create' ? 'primary' : 'secondary'} onClick={start}>
        {props.mode === 'create' ? 'Add rule' : 'Edit rule'}
      </Button>
      {open ? (
        <RuleForm
          key={idempotencyKey}
          {...props}
          idempotencyKey={idempotencyKey}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function RuleForm(props: ReorderRuleDialogProps & { idempotencyKey: string; onClose: () => void }) {
  const { mode, rule, vendors, idempotencyKey, onClose } = props;
  const editing = mode === 'edit' ? rule : undefined;
  const router = useRouter();
  const formId = useId();
  const [itemId, setItemId] = useState<string | null>(editing?.itemId ?? null);
  const [warehouseId, setWarehouseId] = useState<string | null>(editing?.warehouseId ?? null);
  const [minQuantity, setMinQuantity] = useState(editing?.minQuantity ?? '');
  const [reorderQuantity, setReorderQuantity] = useState(editing?.reorderQuantity ?? '');
  const [preferredVendorId, setPreferredVendorId] = useState(editing?.preferredVendorId ?? '');
  const [active, setActive] = useState(editing?.active ?? true);
  const [state, formAction, pending] = useActionState(
    async (previous: ReorderFormState, formData: FormData) => {
      const next = await saveReorderRuleAction(previous, formData);
      if (next.done) {
        onClose();
        router.refresh();
      }
      return next;
    },
    { key: idempotencyKey },
  );
  const vendorOptions: SelectOption[] = [
    { value: '', label: 'No preferred vendor' },
    ...(editing?.preferredVendorId &&
    editing.preferredVendorName &&
    !vendors.some((vendor) => vendor.id === editing.preferredVendorId)
      ? [{ value: editing.preferredVendorId, label: editing.preferredVendorName }]
      : []),
    ...vendors.map((vendor) => ({ value: vendor.id, label: vendor.legalName })),
  ];

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      title={editing ? 'Edit reorder rule' : 'Add reorder rule'}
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
            Save rule
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction}>
        <input type="hidden" name="idempotencyKey" value={state.key} />
        {editing ? <input type="hidden" name="expectedVersion" value={editing.version} /> : null}
        {editing ? (
          <>
            <input type="hidden" name="itemId" value={editing.itemId} />
            <Field label="Item">
              {() => (
                <p>
                  <code>{editing.itemCode}</code> {editing.itemName}
                </p>
              )}
            </Field>
            <input type="hidden" name="warehouseId" value={editing.warehouseId} />
            <Field label="Warehouse">
              {() => (
                <p>
                  <code>{editing.warehouseCode}</code>
                </p>
              )}
            </Field>
          </>
        ) : (
          <>
            <ItemPicker
              name="itemId"
              only="stock"
              value={itemId}
              onChange={(next) => setItemId(next)}
              disabled={pending}
            />
            {state.fieldErrors?.itemId ? <p>{state.fieldErrors.itemId}</p> : null}
            <Field label="Warehouse" error={state.fieldErrors?.warehouseId}>
              {() => (
                <WarehousePicker
                  name="warehouseId"
                  value={warehouseId}
                  onChange={setWarehouseId}
                  disabled={pending}
                />
              )}
            </Field>
          </>
        )}
        <Field
          label="Minimum"
          hint="An alert opens when available stock is at or below this."
          error={state.fieldErrors?.minQuantity}
        >
          {(control) => (
            <Input
              {...control}
              name="minQuantity"
              inputMode="decimal"
              value={minQuantity}
              onChange={(event) => setMinQuantity(event.target.value)}
              required
              disabled={pending}
            />
          )}
        </Field>
        <Field
          label="Reorder quantity"
          hint="The quantity a purchase request from the alert asks for."
          error={state.fieldErrors?.reorderQuantity}
        >
          {(control) => (
            <Input
              {...control}
              name="reorderQuantity"
              inputMode="decimal"
              value={reorderQuantity}
              onChange={(event) => setReorderQuantity(event.target.value)}
              required
              disabled={pending}
            />
          )}
        </Field>
        <Field label="Preferred vendor">
          {(control) => (
            <Select
              {...control}
              name="preferredVendorId"
              options={vendorOptions}
              value={preferredVendorId}
              onChange={(event) => setPreferredVendorId(event.target.value)}
              disabled={pending}
            />
          )}
        </Field>
        <label>
          <Checkbox name="active" checked={active} onCheckedChange={setActive} disabled={pending} />{' '}
          Active
        </label>
        {state.error ? (
          <Alert tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
      </form>
    </Dialog>
  );
}
