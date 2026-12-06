'use client';

import type { GlAccountDto } from '@bos/contracts';
import { useState } from 'react';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';

import { createGlAccountAction, retireGlAccountAction, updateGlAccountAction } from '../actions';
import { initialGlFormState } from '../_lib/state';

export interface AccountDialogProps {
  mode: 'create' | 'edit';
  account?: GlAccountDto;
  accounts: readonly GlAccountDto[];
}

export const ACCOUNT_TYPE_LABELS = {
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expense',
} as const satisfies Record<GlAccountDto['type'], string>;

const CASH_FLOW: readonly { value: string; label: string }[] = [
  { value: '', label: 'None' },
  { value: 'operating', label: 'Operating' },
  { value: 'investing', label: 'Investing' },
  { value: 'financing', label: 'Financing' },
  { value: 'cash', label: 'Cash' },
];

const DESCRIPTION =
  'A change applies at once while the books are in setup. Later it waits for another Finance person to approve it.';

/** A fresh key per dialog: the action rotates it after every answer. */
const newKey = () => crypto.randomUUID();

/** Add an account, or edit one (and retire it while it is active). */
export function AccountDialog({ mode, account, accounts }: AccountDialogProps) {
  const editing = mode === 'edit' && account !== undefined;
  const [type, setType] = useState<GlAccountDto['type']>(account?.type ?? 'asset');
  const [isPostable, setPostable] = useState(account?.isPostable ?? true);
  const [isControl, setControl] = useState(account?.isControl ?? false);
  const [initial] = useState(() => initialGlFormState(newKey()));
  const parents = accounts.filter(
    (a) => !a.isPostable && a.status === 'active' && a.type === type && a.id !== account?.id,
  );
  return (
    <>
      <TransactionFormDialog
        trigger={editing ? 'Edit' : 'Add account'}
        primary={!editing}
        title={editing ? `Edit ${account.code} ${account.name}` : 'Add account'}
        description={DESCRIPTION}
        submit="Save"
        successMessage="Account saved"
        initial={initial}
        action={editing ? updateGlAccountAction : createGlAccountAction}
        reloadHref="/accounting/accounts"
      >
        {(state) => (
          <>
            {editing ? (
              <>
                <input type="hidden" name="id" value={account.id} />
                <input type="hidden" name="expectedVersion" value={account.version} />
              </>
            ) : null}
            {editing ? (
              <Field label="Code">
                {(control) => <Input {...control} value={account.code} readOnly />}
              </Field>
            ) : (
              <Field label="Code" error={state.errors?.code}>
                {(control) => <Input {...control} name="code" maxLength={20} required />}
              </Field>
            )}
            <Field label="Name" error={state.errors?.name}>
              {(control) => (
                <Input
                  {...control}
                  name="name"
                  defaultValue={account?.name ?? ''}
                  maxLength={160}
                  required
                />
              )}
            </Field>
            {editing ? null : (
              <Field label="Type" error={state.errors?.type}>
                {(control) => (
                  <Select
                    {...control}
                    name="type"
                    value={type}
                    onChange={(event) => setType(event.target.value as GlAccountDto['type'])}
                    options={Object.entries(ACCOUNT_TYPE_LABELS).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                  />
                )}
              </Field>
            )}
            <Field label="Parent" error={state.errors?.parentId}>
              {(control) => (
                <Select
                  {...control}
                  name="parentId"
                  defaultValue={account?.parentId ?? ''}
                  options={[
                    { value: '', label: 'No parent' },
                    ...parents.map((p) => ({ value: p.id, label: `${p.code} ${p.name}` })),
                  ]}
                />
              )}
            </Field>
            <Field
              label="Postable"
              hint="A heading account is not postable and groups other accounts."
              error={state.errors?.isPostable}
            >
              {(control) => (
                <Checkbox
                  {...control}
                  name="isPostable"
                  checked={isPostable}
                  onCheckedChange={setPostable}
                />
              )}
            </Field>
            <Field
              label="Control account"
              hint="Only the posting engine writes to a control account, never a manual journal."
              error={state.errors?.isControl}
            >
              {(control) => (
                <Checkbox
                  {...control}
                  name="isControl"
                  checked={isControl}
                  onCheckedChange={setControl}
                />
              )}
            </Field>
            {editing ? null : (
              <Field label="Currency" error={state.errors?.currency}>
                {(control) => (
                  <Select
                    {...control}
                    name="currency"
                    defaultValue=""
                    options={[
                      { value: '', label: 'NPR (default)' },
                      { value: 'INR', label: 'INR' },
                      { value: 'USD', label: 'USD' },
                    ]}
                  />
                )}
              </Field>
            )}
            <Field label="Cash flow" error={state.errors?.cashFlowTag}>
              {(control) => (
                <Select
                  {...control}
                  name="cashFlowTag"
                  defaultValue={account?.cashFlowTag ?? ''}
                  options={CASH_FLOW}
                />
              )}
            </Field>
            {editing ? null : (
              <Field label="Starts on" error={state.errors?.effectiveFrom}>
                {(control) => <DatePicker {...control} name="effectiveFrom" required />}
              </Field>
            )}
          </>
        )}
      </TransactionFormDialog>
      {editing && account.status === 'active' ? <RetireDialog account={account} /> : null}
    </>
  );
}

function RetireDialog({ account }: { account: GlAccountDto }) {
  const [initial] = useState(() => initialGlFormState(newKey()));
  return (
    <TransactionFormDialog
      trigger="Retire"
      destructive
      title={`Retire ${account.code}`}
      description="A retired account takes no new journal lines. Roles and links must point elsewhere first."
      submit="Retire"
      successMessage="Account retired"
      initial={initial}
      action={retireGlAccountAction}
      reloadHref="/accounting/accounts"
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={account.id} />
          <input type="hidden" name="expectedVersion" value={account.version} />
          <Field label="Ends on" error={state.errors?.effectiveTo}>
            {(control) => <DatePicker {...control} name="effectiveTo" required />}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
