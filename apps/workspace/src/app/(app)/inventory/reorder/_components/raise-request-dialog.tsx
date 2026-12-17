'use client';

import type { ReorderAlertView } from '@bos/contracts';
import { useActionState, useId, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { Select, type SelectOption } from '@/components/ui/select';

import { raiseReorderRequestAction } from '../actions';
import { quantityText } from '@/components/supply/format';

export interface RaiseRequestDialogProps {
  alert: ReorderAlertView;
  departments: { id: string; name: string }[];
  costCenters: { id: string; code: string; name: string; status: string }[];
  currencies: readonly string[];
}

export function RaiseRequestDialog({
  alert,
  departments,
  costCenters,
  currencies,
}: RaiseRequestDialogProps) {
  const [open, setOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const start = () => {
    setIdempotencyKey(crypto.randomUUID());
    setOpen(true);
  };
  return (
    <>
      <Button variant="secondary" onClick={start}>
        Raise purchase request
      </Button>
      {open ? (
        <RaiseForm
          key={idempotencyKey}
          alert={alert}
          departments={departments}
          costCenters={costCenters}
          currencies={currencies}
          idempotencyKey={idempotencyKey}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function RaiseForm(
  props: RaiseRequestDialogProps & { idempotencyKey: string; onClose: () => void },
) {
  const { alert, departments, costCenters, currencies, idempotencyKey, onClose } = props;
  const formId = useId();
  const [requestType, setRequestType] = useState('goods');
  const [requiredBy, setRequiredBy] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [costCenterId, setCostCenterId] = useState('');
  const [budgetCode, setBudgetCode] = useState('');
  const [currency, setCurrency] = useState(
    currencies.includes('NPR') ? 'NPR' : (currencies[0] ?? 'NPR'),
  );
  const [estimatedUnitPrice, setEstimatedUnitPrice] = useState('');
  const [state, formAction, pending] = useActionState(raiseReorderRequestAction, {
    key: idempotencyKey,
  });
  const requestTypes: SelectOption[] = [
    { value: 'goods', label: 'Goods' },
    { value: 'service', label: 'Service' },
    { value: 'mixed', label: 'Goods and service' },
  ];
  const departmentOptions: SelectOption[] = [
    { value: '', label: 'Choose a department' },
    ...departments.map((department) => ({ value: department.id, label: department.name })),
  ];
  const costCenterOptions: SelectOption[] = [
    { value: '', label: 'Choose a cost centre' },
    ...costCenters
      .filter((center) => center.status === 'active')
      .map((center) => ({ value: center.id, label: `${center.code} ${center.name}` })),
  ];

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      title="Raise a purchase request"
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
            Create request
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction}>
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <input type="hidden" name="alertId" value={alert.id} />
        <p>
          {quantityText(alert.reorderQuantity)} {alert.unitCode} of <code>{alert.itemCode}</code>{' '}
          {alert.itemName}
        </p>
        {alert.preferredVendorName ? <p>Preferred vendor: {alert.preferredVendorName}</p> : null}
        <Field label="Type">
          {(control) => (
            <Select
              {...control}
              name="requestType"
              options={requestTypes}
              value={requestType}
              onChange={(event) => setRequestType(event.target.value)}
              disabled={pending}
            />
          )}
        </Field>
        <Field label="Needed by" error={state.fieldErrors?.requiredBy}>
          {(control) => (
            <DatePicker
              {...control}
              name="requiredBy"
              value={requiredBy}
              onChange={setRequiredBy}
              required
              validation="aria"
              disabled={pending}
            />
          )}
        </Field>
        <Field label="Department" error={state.fieldErrors?.departmentId}>
          {(control) => (
            <Select
              {...control}
              name="departmentId"
              options={departmentOptions}
              value={departmentId}
              onChange={(event) => setDepartmentId(event.target.value)}
              required
              disabled={pending}
            />
          )}
        </Field>
        <Field label="Cost centre" error={state.fieldErrors?.costCenterId}>
          {(control) => (
            <Select
              {...control}
              name="costCenterId"
              options={costCenterOptions}
              value={costCenterId}
              onChange={(event) => setCostCenterId(event.target.value)}
              required
              disabled={pending}
            />
          )}
        </Field>
        <Field label="Budget code" error={state.fieldErrors?.budgetCode}>
          {(control) => (
            <Input
              {...control}
              name="budgetCode"
              value={budgetCode}
              onChange={(event) => setBudgetCode(event.target.value)}
              maxLength={64}
              required
              disabled={pending}
            />
          )}
        </Field>
        <Field label="Currency">
          {(control) => (
            <Select
              {...control}
              name="currency"
              options={currencies.map((code) => ({ value: code, label: code }))}
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
              disabled={pending}
            />
          )}
        </Field>
        <Field label="Estimated unit price" error={state.fieldErrors?.estimatedUnitPrice}>
          {(control) => (
            <Input
              {...control}
              name="estimatedUnitPrice"
              inputMode="decimal"
              value={estimatedUnitPrice}
              onChange={(event) => setEstimatedUnitPrice(event.target.value)}
              required
              disabled={pending}
            />
          )}
        </Field>
        {state.error ? (
          <Alert tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
      </form>
    </Dialog>
  );
}
