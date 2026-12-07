'use client';

import type { GlAccountDto } from '@bos/contracts';
import { useState } from 'react';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input } from '@/components/ui/field';
import { Select } from '@/components/ui/select';

import {
  createGlAccountAction,
  updateGlAccountAction,
  retireGlAccountAction,
  loadDefaultChartAction,
} from '../actions';
import { initialGlFormState } from '../_lib/state';
import styles from '../accounts.module.css';

const PATH = '/accounting/accounts';
const types = ['asset', 'liability', 'equity', 'income', 'expense'];
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export interface AccountDialogProps {
  mode: 'create' | 'edit';
  account?: GlAccountDto;
  accounts: readonly GlAccountDto[];
  keySeed: string;
}
export function AccountDialog({ mode, account, accounts, keySeed }: AccountDialogProps) {
  const editing = mode === 'edit' && account !== undefined;
  const [type, setType] = useState<string>(account?.type ?? 'asset');
  const [parentId, setParentId] = useState(account?.parentId ?? '');
  const [code, setCode] = useState(account?.code ?? '');
  const [name, setName] = useState(account?.name ?? '');
  const [postable, setPostable] = useState(account?.isPostable ?? true);
  const [control, setControl] = useState(account?.isControl ?? false);
  const [currency, setCurrency] = useState<string>(account?.currency ?? '');
  const [cashFlow, setCashFlow] = useState<string>(account?.cashFlowTag ?? '');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  return (
    <div className={styles.inline}>
      <TransactionFormDialog
        trigger={editing ? 'Edit' : 'Add account'}
        primary={!editing}
        title={editing ? `Edit ${account.code} ${account.name}` : 'Add account'}
        description="A change applies at once while the books are in setup. Later it waits for another Finance person to approve it."
        submit="Save"
        successMessage="Account saved"
        initial={initialGlFormState(keySeed + '-edit')}
        action={editing ? updateGlAccountAction : createGlAccountAction}
        reloadHref={PATH}
      >
        {(state) => (
          <>
            {editing && (
              <>
                <input type="hidden" name="id" value={account.id} />
                <input type="hidden" name="expectedVersion" value={account.version} />
              </>
            )}
            <Field label="Code" error={state.errors?.code}>
              {(props) => (
                <Input
                  {...props}
                  name="code"
                  value={code}
                  readOnly={editing}
                  onChange={(e) => setCode(e.target.value)}
                  maxLength={20}
                />
              )}
            </Field>
            <Field label="Name" error={state.errors?.name}>
              {(props) => (
                <Input
                  {...props}
                  name="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={160}
                />
              )}
            </Field>
            {!editing && (
              <Field label="Type" error={state.errors?.type}>
                {(props) => (
                  <Select
                    {...props}
                    name="type"
                    value={type}
                    onChange={(e) => {
                      setType(e.target.value);
                      setParentId('');
                    }}
                    options={types.map((value) => ({ value, label: capitalize(value) }))}
                  />
                )}
              </Field>
            )}
            <Field label="Parent" optional error={state.errors?.parentId}>
              {(props) => (
                <Select
                  {...props}
                  name="parentId"
                  value={parentId}
                  onChange={(e) => setParentId(e.target.value)}
                  options={[
                    { value: '', label: 'No parent' },
                    ...accounts
                      .filter(
                        (a) =>
                          !a.isPostable &&
                          a.status === 'active' &&
                          a.type === type &&
                          a.id !== account?.id,
                      )
                      .map((a) => ({ value: a.id, label: `${a.code} ${a.name}` })),
                  ]}
                />
              )}
            </Field>
            <Field
              label="Postable"
              hint="A heading account is not postable and groups other accounts."
              error={state.errors?.isPostable}
            >
              {(props) => (
                <Checkbox
                  {...props}
                  name="isPostable"
                  checked={postable}
                  onCheckedChange={setPostable}
                />
              )}
            </Field>
            <Field
              label="Control account"
              hint="Only the posting engine writes to a control account, never a manual journal."
              error={state.errors?.isControl}
            >
              {(props) => (
                <Checkbox
                  {...props}
                  name="isControl"
                  checked={control}
                  onCheckedChange={setControl}
                />
              )}
            </Field>
            {!editing && (
              <Field label="Currency" optional error={state.errors?.currency}>
                {(props) => (
                  <Select
                    {...props}
                    name="currency"
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    options={[
                      { value: '', label: 'NPR (default)' },
                      { value: 'INR', label: 'INR' },
                      { value: 'USD', label: 'USD' },
                    ]}
                  />
                )}
              </Field>
            )}
            <Field label="Cash flow" optional error={state.errors?.cashFlowTag}>
              {(props) => (
                <Select
                  {...props}
                  name="cashFlowTag"
                  value={cashFlow}
                  onChange={(e) => setCashFlow(e.target.value)}
                  options={[
                    { value: '', label: 'None' },
                    ...['operating', 'investing', 'financing', 'cash'].map((value) => ({
                      value,
                      label: capitalize(value),
                    })),
                  ]}
                />
              )}
            </Field>
            {!editing && (
              <Field label="Starts on" error={state.errors?.effectiveFrom}>
                {(props) => (
                  <DatePicker
                    {...props}
                    name="effectiveFrom"
                    value={startsOn}
                    onChange={setStartsOn}
                    required
                  />
                )}
              </Field>
            )}
          </>
        )}
      </TransactionFormDialog>
      {editing && account.status === 'active' && (
        <TransactionFormDialog
          trigger="Retire"
          destructive
          title={`Retire ${account.code}`}
          description="A retired account takes no new journal lines. Roles and links must point elsewhere first."
          submit="Retire"
          successMessage="Account retired"
          initial={initialGlFormState(keySeed + '-retire')}
          action={retireGlAccountAction}
          reloadHref={PATH}
        >
          {(state) => (
            <>
              <input type="hidden" name="id" value={account.id} />
              <input type="hidden" name="expectedVersion" value={account.version} />
              <Field label="Ends on" error={state.errors?.effectiveTo}>
                {(props) => (
                  <DatePicker
                    {...props}
                    name="effectiveTo"
                    value={endsOn}
                    onChange={setEndsOn}
                    required
                  />
                )}
              </Field>
            </>
          )}
        </TransactionFormDialog>
      )}
    </div>
  );
}

export function LoadDefaultChart({ keySeed }: { keySeed: string }) {
  return (
    <TransactionFormDialog
      trigger="Load default chart"
      primary
      title="Load the default chart"
      description="Adds the example accounts, links each bank and expense account, and sets the account roles. Every row is marked Example until an accountant signs it off."
      submit="Load default chart"
      successMessage="Default chart loaded"
      initial={initialGlFormState(keySeed)}
      action={loadDefaultChartAction}
      reloadHref={PATH}
    >
      {() => null}
    </TransactionFormDialog>
  );
}
