'use client';

import type { ContractDto, SignerCandidatesDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Radio, RadioGroup } from '@/components/ui/checkbox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { MemberPicker } from '@/components/ui/member-picker';

import { sendForSignatureAction, type SigningActionState } from '../[id]/signing-actions';
import styles from './contracts.module.css';

export function SendForSignatureDialog({
  contract,
  candidates,
  idempotencyKey,
}: {
  contract: ContractDto;
  candidates: SignerCandidatesDto;
  idempotencyKey: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<SigningActionState, FormData>(
    async (previous, form) => {
      const result = await sendForSignatureAction(previous, form);
      if (result.saved) setOpen(false);
      return result;
    },
    { key: idempotencyKey },
  );
  const missing = candidates.customer.length === 0 || candidates.company.length === 0;
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        trigger={
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Send for signature
          </Button>
        }
        title="Send for signature"
        description="Choose the people who will sign this contract."
        size="medium"
        footer={
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            {!missing ? (
              <Button type="submit" form="send-signature-form" disabled={pending}>
                {pending ? 'Sending…' : 'Send'}
              </Button>
            ) : null}
          </>
        }
      >
        {missing ? (
          <div className={styles.signingStack}>
            {candidates.customer.length === 0 ? (
              <p>This customer has no portal user yet. Invite one first.</p>
            ) : null}
            {candidates.company.length === 0 ? (
              <p>Name the company signatories in Settings first.</p>
            ) : null}
          </div>
        ) : (
          <form id="send-signature-form" noValidate action={action} className={styles.form}>
            <input type="hidden" name="contractId" value={contract.id} />
            <input type="hidden" name="versionId" value={contract.currentVersion.id} />
            <input type="hidden" name="expectedVersion" value={contract.currentVersion.version} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            <Field label="Customer signers">
              {(control) => (
                <MemberPicker
                  id={control.id}
                  labelledBy={control['aria-labelledby']}
                  describedBy={control['aria-describedby']}
                  invalid={control['aria-invalid'] === true}
                  name="customerSignerId"
                  required
                  placeholder="Search by name or email"
                  emptyText="No customer admins can sign this contract."
                  people={candidates.customer.map((candidate) => ({
                    id: candidate.userId,
                    name: candidate.name,
                    role: 'Customer admin',
                    searchText: candidate.email,
                  }))}
                />
              )}
            </Field>
            <Field label="Company signatory">
              {(control) => (
                <MemberPicker
                  id={control.id}
                  labelledBy={control['aria-labelledby']}
                  describedBy={control['aria-describedby']}
                  invalid={control['aria-invalid'] === true}
                  name="companySignerId"
                  required
                  placeholder="Search by name or email"
                  emptyText="No company signatories can sign contracts."
                  people={candidates.company.map((candidate) => ({
                    id: candidate.userId,
                    name: candidate.name,
                    role: 'Company signatory',
                    searchText: candidate.email,
                  }))}
                />
              )}
            </Field>
            <fieldset className={styles.form}>
              <legend>Signing order</legend>
              <RadioGroup name="order" defaultValue="customer_first" aria-label="Signing order">
                <label>
                  <Radio value="customer_first" />
                  Customer first
                </label>
                <label>
                  <Radio value="company_first" />
                  Company first
                </label>
              </RadioGroup>
            </fieldset>
            <Field label="Expires on" optional>
              {(control) => <DatePicker {...control} name="expiresOn" validation="aria" />}
            </Field>
            {state.error ? (
              <Alert tone="error" role="alert">
                {state.error}
              </Alert>
            ) : null}
          </form>
        )}
      </Dialog>
      {state.saved ? (
        <p className={styles.status} role="status">
          {state.saved}
        </p>
      ) : null}
    </>
  );
}
