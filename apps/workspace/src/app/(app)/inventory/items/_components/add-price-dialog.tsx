'use client';

import { kathmanduDateString } from '@bos/locale';
import { useActionState, useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { IDLE, type ActionState } from '../../../settings/action-state';
import { FormStatus } from '../../../settings/ui';
import { addPriceAction } from '../actions';

import styles from '../items.module.css';

const CURRENCIES = ['NPR', 'INR', 'USD'] as const;

/**
 * The item page's Add price button. Each opening makes its own Idempotency-Key (in the click, never in the server
 * render) and mounts a fresh dialog, so the fields start clean, with today as the start date.
 */
export function AddPriceDialog({ itemId }: { itemId: string }) {
  const [open, setOpen] = useState<{ key: string; today: string } | null>(null);
  return (
    <>
      <Button
        variant="secondary"
        onClick={() =>
          setOpen({ key: crypto.randomUUID(), today: kathmanduDateString(new Date()) })
        }
      >
        Add price
      </Button>
      {open !== null ? (
        <PriceDialog
          itemId={itemId}
          idempotencyKey={open.key}
          today={open.today}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function PriceDialog({
  itemId,
  idempotencyKey,
  today,
  onClose,
}: {
  itemId: string;
  idempotencyKey: string;
  today: string;
  onClose: () => void;
}) {
  const formId = useId();
  const [currency, setCurrency] = useState<string>('NPR');
  const [unitPrice, setUnitPrice] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  // A saved price closes the dialog, which unmounts its FormStatus, so the success toast is raised here.
  const [state, formAction, pending] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const next = await addPriceAction(previous, formData);
      if (next.status === 'ok') {
        toast.success(next.message);
        onClose();
      }
      return next;
    },
    IDLE,
  );
  const errors = state.fieldErrors ?? {};

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Add price"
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
            Save price
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction} className={styles.dialogForm}>
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <input type="hidden" name="itemId" value={itemId} />
        <Field label="Currency" error={errors.currency}>
          {(control) => (
            <Select
              name="currency"
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
              {...control}
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Price" error={errors.unitPrice}>
          {(control) => (
            <Input
              name="unitPrice"
              value={unitPrice}
              onChange={(event) => setUnitPrice(event.currentTarget.value)}
              inputMode="decimal"
              autoComplete="off"
              required
              {...control}
            />
          )}
        </Field>
        <Field label="From" error={errors.effectiveFrom}>
          {(control) => (
            <DatePicker
              name="effectiveFrom"
              value={effectiveFrom}
              onChange={setEffectiveFrom}
              required
              validation="aria"
              {...control}
            />
          )}
        </Field>
        <FormStatus state={state} pending={pending} successToast={false} />
      </form>
    </Dialog>
  );
}
