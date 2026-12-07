'use client';

import type { ContractType } from '@bos/contracts';
import Link from 'next/link';
import { useActionState, useId, useState } from 'react';

import { CONTRACT_TYPE_LABELS } from '@/app/(app)/settings/documents/templates/_components/labels';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { Select } from '@/components/ui/select';

import { createContractAction, type ContractFormState } from '../actions';
import { COMMERCIAL_TYPES } from '../_lib/model';
import styles from './contracts.module.css';

export interface NewContractDialogProps {
  quotations: readonly { versionId: string; label: string }[] | null;
  customers: readonly { id: string; label: string }[] | null;
  templates: readonly { id: string; contractType: ContractType; label: string }[] | null;
  idempotencyKey: string;
}

export function NewContractDialog(props: NewContractDialogProps) {
  const formId = useId();
  const [state, action, pending] = useActionState<ContractFormState, FormData>(
    createContractAction,
    {
      key: props.idempotencyKey,
      errors: {},
    },
  );
  const [type, setType] = useState<ContractType>('fixed_price');
  const [selected, setSelected] = useState('');
  const [open, setOpen] = useState(false);
  const [template, setTemplate] = useState('');
  const [title, setTitle] = useState('');
  const commercial = COMMERCIAL_TYPES.includes(type);
  const name = commercial ? 'quotationVersionId' : 'customerId';
  const options = commercial
    ? props.quotations?.map((q) => ({ id: q.versionId, label: q.label }))
    : props.customers;
  const unavailable = options == null || options.length === 0 || props.templates === null;
  const listError = 'The list could not be loaded. Reload the page to try again.';
  return (
    <Dialog
      trigger={<Button>New contract</Button>}
      title="New contract"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" form={formId} disabled={pending || unavailable}>
            {pending ? 'Creating…' : 'Create draft'}
          </Button>
        </>
      }
    >
      <form noValidate id={formId} action={action}>
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <fieldset className={styles.form} disabled={pending}>
          {state.error || state.errors.form ? (
            <Alert
              tone="error"
              role="alert"
              actions={state.reload ? <Link href="/contracts">Reload</Link> : null}
            >
              {state.error ?? state.errors.form}
            </Alert>
          ) : null}
          <Field label="Type" error={state.errors.contractType}>
            {(control) => (
              <Select
                name="contractType"
                value={type}
                onChange={(e) => {
                  setType(e.target.value as ContractType);
                  setSelected('');
                  setTemplate('');
                  setOpen(false);
                }}
                {...control}
              >
                {Object.entries(CONTRACT_TYPE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label={commercial ? 'Accepted quotation' : 'Customer'}
            error={
              state.errors[name] ??
              (options == null
                ? listError
                : options.length === 0
                  ? commercial
                    ? 'There is no accepted quotation to make a contract from.'
                    : 'There is no customer to contract with.'
                  : undefined)
            }
          >
            {(control) => (
              <Combobox
                key={name}
                name={name}
                id={control.id}
                labelledBy={control['aria-labelledby']}
                describedBy={control['aria-describedby']}
                invalid={control['aria-invalid'] === true}
                options={options ?? []}
                value={selected}
                onChange={setSelected}
                open={open}
                onOpenChange={setOpen}
                disabled={unavailable}
                required
              />
            )}
          </Field>
          <Field
            label="Template"
            error={state.errors.templateId ?? (props.templates === null ? listError : undefined)}
          >
            {(control) => (
              <Select
                name="templateId"
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
                {...control}
              >
                <option value="">Default template</option>
                {props.templates
                  ?.filter((t) => t.contractType === type)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Title" error={state.errors.title}>
            {(control) => (
              <Input
                name="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={200}
                required
                {...control}
              />
            )}
          </Field>
        </fieldset>
      </form>
    </Dialog>
  );
}
