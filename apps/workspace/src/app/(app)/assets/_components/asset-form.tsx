'use client';
import { useActionState } from 'react';
import Link from 'next/link';
import type { AssetClassDto } from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { createAssetAction } from '../new/actions';
import type { ActionState } from '../_lib/model';
export function AssetForm({
  classes,
  prefill,
}: {
  classes: AssetClassDto[];
  prefill?: Record<string, string | undefined>;
}) {
  const [state, action, pending] = useActionState(createAssetAction, {
    status: 'idle',
  } as ActionState);
  const errors = state.status === 'invalid' ? state.errors : {};
  return (
    <form action={action} noValidate>
      <Field label="Name" error={errors.name}>
        {(c) => <input {...c} name="name" required maxLength={200} defaultValue={prefill?.name} />}
      </Field>
      {classes.every((x) => x.status !== 'active') ? (
        <p>
          Add an asset class first. <Link href="/assets/classes">Asset classes</Link>
        </p>
      ) : null}
      <Field label="Asset class" error={errors.assetClassId}>
        {(c) => (
          <Select {...c} name="assetClassId" required>
            <option value="">Choose a class</option>
            {classes
              .filter((x) => x.status === 'active')
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
          </Select>
        )}
      </Field>
      <Field label="Date acquired" error={errors.acquiredOn}>
        {(c) => <DatePicker {...c} name="acquiredOn" required defaultValue={prefill?.acquiredOn} />}
      </Field>
      <Field label="Cost (NPR)" error={errors.cost}>
        {(c) => (
          <input {...c} name="cost" inputMode="decimal" required defaultValue={prefill?.cost} />
        )}
      </Field>
      <Field label="Serial number" optional>
        {(c) => <input {...c} name="serialNo" defaultValue={prefill?.serialNo} />}
      </Field>
      <Field label="Location" optional>
        {(c) => <input {...c} name="location" />}
      </Field>
      <Field label="Depreciation already taken" optional>
        {(c) => <input {...c} name="openingAccumulated" inputMode="decimal" defaultValue="0" />}
      </Field>
      {['receiptSerialId', 'receiptLineId', 'vendorBillLineId', 'purchaseOrderLineId'].map((k) =>
        prefill?.[k] ? <input key={k} type="hidden" name={k} value={prefill[k]} /> : null,
      )}
      {state.status === 'error' ? <Alert tone="error">{state.message}</Alert> : null}
      <Button
        type="submit"
        disabled={pending || classes.every((x) => x.status !== 'active')}
        disabledReason={
          classes.every((x) => x.status !== 'active') ? 'Add an asset class first.' : ''
        }
      >
        {pending ? 'Adding…' : 'Add asset'}
      </Button>
    </form>
  );
}
