'use client';

import type {
  EmployeeBankAccountDto,
  EmployeeIdentifierDto,
  EmployeeIdentifierKind,
} from '@bos/contracts';
import { useActionState, useEffect } from 'react';
import { EMPLOYEE_IDENTIFIER_KINDS } from '@bos/contracts';
import {
  EMPLOYEE_IDENTIFIER_KIND_LABELS,
  EMPLOYEE_BANK_ACCOUNT_STATUS_LABELS,
} from '@/components/people/labels/people';
import { SensitiveValue } from '@/components/ui/sensitive-value';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { Badge } from '@/components/ui/badge';
import { Panel } from '@/components/ui/panel';
import { Table, Th, Td } from '@/components/ui/table';
import {
  addBankAccountAction,
  revealBankAccountAction,
  revealIdentifierAction,
  retireBankAccountAction,
  setIdentifierAction,
  setPrimaryBankAccountAction,
} from '../actions';
import { IDLE } from '../../settings/action-state';
import { CommandButton } from './command-button';
import { Checkbox } from '@/components/ui/checkbox';
import { stepUpLoginUrl } from '@/lib/step-up';
import { toast } from '@/components/ui/toast';

export function BankAndIdsTab({
  employeeId,
  identifiers,
  accounts,
  canSetIds,
  canWriteBank,
  idempotencyKey,
}: {
  employeeId: string;
  identifiers: readonly EmployeeIdentifierDto[] | null;
  accounts: readonly EmployeeBankAccountDto[] | null;
  canSetIds: boolean;
  canWriteBank: boolean;
  idempotencyKey: string;
}) {
  return (
    <>
      {identifiers ? (
        <Panel title="Identity numbers">
          <ul>
            {EMPLOYEE_IDENTIFIER_KINDS.map((kind: EmployeeIdentifierKind) => {
              const row = identifiers.find((item) => item.kind === kind);
              if (!row) return null;
              const label = EMPLOYEE_IDENTIFIER_KIND_LABELS[kind];
              return (
                <li key={kind}>
                  <strong>{label}</strong>
                  {row.purged ? (
                    <span>Removed</span>
                  ) : (
                    <SensitiveValue
                      label={`${label} number`}
                      masked={row.last4 === null ? '' : `•••• ${row.last4}`}
                      reveal={() => revealIdentifierAction(employeeId, kind)}
                    />
                  )}
                  {canSetIds ? <IdentifierDialog employeeId={employeeId} kind={kind} /> : null}
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : null}
      {accounts ? (
        <Panel
          title="Bank accounts"
          actions={
            canWriteBank ? (
              <BankDialog employeeId={employeeId} idempotencyKey={idempotencyKey} />
            ) : null
          }
        >
          <Table caption="Bank accounts">
            <thead>
              <tr>
                <Th>Bank</Th>
                <Th>Account name</Th>
                <Th>Account number</Th>
                <Th>Status</Th>
                {canWriteBank ? <Th pinned>Actions</Th> : null}
              </tr>
            </thead>
            <tbody>
              {accounts.map((account) => (
                <tr key={account.id}>
                  <Td>{account.bankName}</Td>
                  <Td>{account.accountName}</Td>
                  <Td>
                    {account.purged ? (
                      'Removed'
                    ) : (
                      <SensitiveValue
                        label="Bank account number"
                        masked={account.last4 ? `•••• ${account.last4}` : ''}
                        reveal={() => revealBankAccountAction(employeeId, account.id)}
                      />
                    )}
                    {account.isPrimary ? <Badge>Primary</Badge> : null}
                  </Td>
                  <Td>{EMPLOYEE_BANK_ACCOUNT_STATUS_LABELS[account.status]}</Td>
                  {canWriteBank ? (
                    <Td pinned>
                      {account.status === 'active' && !account.isPrimary ? (
                        <CommandButton
                          label="Make primary"
                          action={setPrimaryBankAccountAction}
                          fields={{
                            employeeId,
                            accountId: account.id,
                            expectedVersion: String(account.version),
                          }}
                        />
                      ) : null}
                      {account.status === 'active' ? (
                        <CommandButton
                          label="Retire account"
                          action={retireBankAccountAction}
                          fields={{
                            employeeId,
                            accountId: account.id,
                            expectedVersion: String(account.version),
                          }}
                          confirm={{
                            title: 'Retire account',
                            body: 'This account will no longer be active.',
                          }}
                        />
                      ) : null}
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      ) : null}
    </>
  );
}

function IdentifierDialog({
  employeeId,
  kind,
}: {
  employeeId: string;
  kind: EmployeeIdentifierKind;
}) {
  const [state, action, pending] = useActionState(setIdentifierAction, IDLE);
  useEffect(() => {
    if (state.status === 'ok') toast.success(state.message);
  }, [state]);
  return (
    <Dialog title="Set number" trigger={<Button variant="secondary">Set number</Button>}>
      <form noValidate action={action}>
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="kind" value={kind} />
        <Field label="Number">{(control) => <Input name="value" required {...control} />}</Field>
        {state.status === 'error' ? (
          state.message === 'STEP_UP' ? (
            <a href={stepUpLoginUrl(`/people/${employeeId}?tab=bank-and-ids`)}>
              Sign in again to save this.
            </a>
          ) : (
            <p role="alert">{state.message}</p>
          )
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </form>
    </Dialog>
  );
}

function BankDialog({
  employeeId,
  idempotencyKey,
}: {
  employeeId: string;
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState(addBankAccountAction, IDLE);
  useEffect(() => {
    if (state.status === 'ok') toast.success(state.message);
  }, [state]);
  return (
    <Dialog title="Add bank account" trigger={<Button>Add bank account</Button>}>
      <form noValidate action={action}>
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <Field label="Bank">{(control) => <Input name="bankName" required {...control} />}</Field>
        <Field label="Branch" optional>
          {(control) => <Input name="branch" {...control} />}
        </Field>
        <Field label="Account name">
          {(control) => <Input name="accountName" required {...control} />}
        </Field>
        <Field label="Account number">
          {(control) => <Input name="accountNumber" required {...control} />}
        </Field>
        <label>
          <Checkbox name="isPrimary" />
          Make this the primary account
        </label>
        {state.status === 'error' ? (
          state.message === 'STEP_UP' ? (
            <a href={stepUpLoginUrl(`/people/${employeeId}?tab=bank-and-ids`)}>
              Sign in again to save this.
            </a>
          ) : (
            <p role="alert">{state.message}</p>
          )
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Save'}
        </Button>
      </form>
    </Dialog>
  );
}
