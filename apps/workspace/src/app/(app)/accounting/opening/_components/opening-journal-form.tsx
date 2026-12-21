'use client';

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

import { Dec, moneyToString } from '@bos/money-rules';
import type { GlAccountDto, ManualJournalDto } from '@bos/contracts';
import type { ComboboxOption } from '@/components/ui/combobox-model';
import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Combobox, useExclusiveOpen } from '@/components/ui/combobox';
import { Field, Input, Select } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';
import { toast } from '@/components/ui/toast';

import { createOpeningJournalAction, submitOpeningJournalAction } from '../actions';
import { initialOpeningState, type OpeningFormState } from '../_lib/state';

type Line = { glAccountId: string; side: 'debit' | 'credit'; amount: string };
const emptyLine = (): Line => ({ glAccountId: '', side: 'debit', amount: '' });

function totals(lines: readonly Line[]) {
  try {
    const debit = lines
      .filter((line) => line.side === 'debit')
      .reduce((sum, line) => sum.plus(new Dec(line.amount || '0')), new Dec(0));
    const credit = lines
      .filter((line) => line.side === 'credit')
      .reduce((sum, line) => sum.plus(new Dec(line.amount || '0')), new Dec(0));
    return {
      debit: moneyToString(debit),
      credit: moneyToString(credit),
      difference: moneyToString(debit.minus(credit)),
    };
  } catch {
    return { debit: '0.00', credit: '0.00', difference: '0.00' };
  }
}

const statusLabel = (status: string) =>
  status === 'pending_approval' ? 'Waiting for approval' : status === 'posted' ? 'Posted' : 'Draft';

export function OpeningJournalForm({
  journal,
  accounts,
  idempotencyKey,
}: {
  journal: ManualJournalDto | null;
  accounts: readonly GlAccountDto[];
  idempotencyKey: string;
}) {
  if (journal) {
    return (
      <div style={{ display: 'grid', gap: 12 }}>
        <p>
          Opening journal {journal.number ?? 'Draft'}, {statusLabel(journal.status)}
        </p>
        <p>Total (NPR) {journal.totalNpr ?? '-'}</p>
        <p>
          <a href={`/accounting/manual-journals/${encodeURIComponent(journal.id)}`}>
            Open the journal
          </a>
        </p>
        {journal.status === 'draft' ? (
          <TransactionFormDialog<OpeningFormState>
            trigger="Submit the opening journal"
            title="Submit the opening journal for approval"
            description="Debits and credits must be equal. Finance approves it like any manual journal."
            submit="Submit"
            successMessage="Sent for approval"
            initial={initialOpeningState(idempotencyKey)}
            action={submitOpeningJournalAction}
            reloadHref="/accounting/opening"
          >
            {() => (
              <>
                <input type="hidden" name="id" value={journal.id} />
                <input type="hidden" name="expectedVersion" value={journal.version} />
              </>
            )}
          </TransactionFormDialog>
        ) : null}
      </div>
    );
  }

  return <NewOpeningJournal accounts={accounts} idempotencyKey={idempotencyKey} />;
}

function NewOpeningJournal({
  accounts,
  idempotencyKey,
}: {
  accounts: readonly GlAccountDto[];
  idempotencyKey: string;
}) {
  const router = useRouter();
  const [state, dispatch, pending] = useActionState(
    createOpeningJournalAction,
    initialOpeningState(idempotencyKey),
  );
  const [lines, setLines] = useState<Line[]>([emptyLine(), emptyLine()]);
  const picker = useExclusiveOpen();
  const accountOptions: ComboboxOption[] = accounts.map((account) => ({
    id: account.id,
    label: `${account.code} ${account.name}`,
  }));
  const total = totals(lines);

  useEffect(() => {
    if (!state.done) return;
    toast.success('Opening journal saved');
    router.refresh();
  }, [router, state.done]);

  return (
    <form action={dispatch} noValidate style={{ display: 'grid', gap: 16 }}>
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      <Field label="Memo" error={state.errors?.memo}>
        {(control) => (
          <Input
            {...control}
            name="memo"
            defaultValue="Opening balances"
            maxLength={500}
            required
          />
        )}
      </Field>
      <p>
        Enter the balance of every account on the opening date except stock, receivables and
        payables. Receivables and payables come from the import below.
      </p>
      <div style={{ display: 'grid', gap: 16 }}>
        {lines.map((line, index) => {
          const prefix = `line:${index}:`;
          return (
            <fieldset
              key={index}
              style={{ border: '1px solid var(--border-subtle)', borderRadius: 12, padding: 16 }}
            >
              <legend>Line {index + 1}</legend>
              <div
                style={{
                  display: 'grid',
                  gap: 16,
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
                }}
              >
                <Field label="Account" error={state.errors?.[`${prefix}glAccountId`]}>
                  {(control) => (
                    <>
                      <input type="hidden" name={`${prefix}glAccountId`} value={line.glAccountId} />
                      <Combobox
                        {...control}
                        options={accountOptions}
                        value={line.glAccountId}
                        onChange={(id) =>
                          setLines((current) =>
                            current.map((item, at) =>
                              at === index ? { ...item, glAccountId: id } : item,
                            ),
                          )
                        }
                        open={picker.isOpen(`account-${index}`)}
                        onOpenChange={(open) => picker.setOpen(`account-${index}`, open)}
                        placeholder="Search by code or name"
                        emptyText="No active postable accounts."
                        noMatchText="No account matches. Search by code or name."
                      />
                    </>
                  )}
                </Field>
                <Field label="Debit or credit" error={state.errors?.[`${prefix}side`]}>
                  {(control) => (
                    <Select
                      {...control}
                      name={`${prefix}side`}
                      value={line.side}
                      onChange={(event) =>
                        setLines((current) =>
                          current.map((item, at) =>
                            at === index
                              ? { ...item, side: event.target.value as Line['side'] }
                              : item,
                          ),
                        )
                      }
                    >
                      <option value="debit">Debit</option>
                      <option value="credit">Credit</option>
                    </Select>
                  )}
                </Field>
                <Field label="Amount (NPR)" error={state.errors?.[`${prefix}amount`]}>
                  {(control) => (
                    <MoneyInput
                      {...control}
                      name={`${prefix}amount`}
                      value={line.amount}
                      onValueChange={(amount) =>
                        setLines((current) =>
                          current.map((item, at) => (at === index ? { ...item, amount } : item)),
                        )
                      }
                      currency="NPR"
                      min="0.01"
                      required
                      disabled={pending}
                    />
                  )}
                </Field>
              </div>
              {lines.length > 2 ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => setLines((current) => current.filter((_, at) => at !== index))}
                >
                  Remove line {index + 1}
                </Button>
              ) : null}
            </fieldset>
          );
        })}
      </div>
      {state.errors?.lines ? <p role="alert">{state.errors.lines}</p> : null}
      <Button
        type="button"
        variant="secondary"
        disabled={pending || lines.length >= 500}
        onClick={() => setLines((current) => [...current, emptyLine()])}
      >
        Add line
      </Button>
      <p aria-live="polite">
        Debit {total.debit} · Credit {total.credit} · Difference {total.difference}
      </p>
      <Button type="submit" variant="primary" disabled={pending} aria-busy={pending || undefined}>
        Save the opening journal
      </Button>
    </form>
  );
}
