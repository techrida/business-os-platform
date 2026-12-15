'use client';

import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { Select } from '@/components/ui/select';

import { disposeAssetAction } from './dispose-actions';
import type { DepreciationActionState } from '../depreciation/actions';

export function DisposeDialog({
  assetId,
  version,
  bankAccounts,
  today,
  idempotencyKey,
}: {
  assetId: string;
  version: number;
  bankAccounts: readonly { id: string; name: string }[];
  today: string;
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState<DepreciationActionState, FormData>(
    disposeAssetAction,
    { key: idempotencyKey },
  );
  const [kind, setKind] = useState('scrap');
  const [date, setDate] = useState(today);
  return (
    <Dialog
      trigger={<Button variant="secondary">Dispose</Button>}
      title="Dispose of asset"
      description="Send this disposal for approval. The asset stays in use until it is approved."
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
          <Button type="submit" form="dispose-asset-form" disabled={pending}>
            {pending ? 'Sending' : 'Send for approval'}
          </Button>
        </>
      }
    >
      <form id="dispose-asset-form" action={action} noValidate>
        <input type="hidden" name="assetId" value={assetId} />
        <input type="hidden" name="expectedVersion" value={version} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        {state.error ? (
          <Alert tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
        <Field label="Date" error={state.errors?.disposedOn}>
          {(control) => (
            <DatePicker
              name="disposedOn"
              required
              max={today}
              value={date}
              onChange={setDate}
              validation="aria"
              {...control}
            />
          )}
        </Field>
        <Field label="Type" error={state.errors?.kind}>
          {(control) => (
            <Select
              name="kind"
              value={kind}
              onChange={(event) => setKind(event.target.value)}
              options={[
                { value: 'sale', label: 'Sale' },
                { value: 'scrap', label: 'Scrap' },
                { value: 'loss', label: 'Loss' },
              ]}
              {...control}
            />
          )}
        </Field>
        {kind === 'sale' ? (
          <>
            <Field label="Proceeds" error={state.errors?.proceeds}>
              {(control) => (
                <Input name="proceeds" defaultValue="0.00" inputMode="decimal" {...control} />
              )}
            </Field>
            <Field label="Received into" optional error={state.errors?.proceedsBankAccountId}>
              {(control) => (
                <Select
                  name="proceedsBankAccountId"
                  options={[
                    { value: '', label: 'Choose a bank account' },
                    ...bankAccounts.map((account) => ({ value: account.id, label: account.name })),
                  ]}
                  {...control}
                />
              )}
            </Field>
          </>
        ) : null}
        <span className="sr-only" role="status">
          {pending ? 'Sending disposal for approval' : ''}
        </span>
      </form>
    </Dialog>
  );
}
