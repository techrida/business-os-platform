'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

import type { GlAccountDto, ManualJournalDetailDto } from '@bos/contracts';
import type { ComboboxOption } from '@/components/ui/combobox-model';
import { useFocusOnProblem } from '@/components/p2/quotations/action-dialog';
import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Combobox, useExclusiveOpen } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { Icon } from '@/components/ui/icon';
import { MoneyInput } from '@/components/ui/number-input';
import { Panel } from '@/components/ui/panel';
import { toast } from '@/components/ui/toast';
import { MANUAL_JOURNAL_KINDS, MANUAL_JOURNAL_STATUSES } from '@bos/contracts';

import {
  createManualJournalAction,
  discardManualJournalAction,
  reverseManualJournalAction,
  submitManualJournalAction,
  updateManualJournalAction,
} from '../actions';
import { formTotals, MAX_LINES, valuesFromJournal } from '../_lib/forms';
import { initialManualJournalFormState, type ManualJournalFormState } from '../_lib/state';

const LIST_PATH = '/accounting/manual-journals';
const CUSTOMER_ROLES = new Set(['ar_control', 'customer_advances']);
const VENDOR_ROLES = new Set(['ap_control', 'vendor_advances']);

interface LineValues {
  glAccountId: string;
  side: string;
  currency: string;
  amount: string;
  fxRate: string;
  partyId: string;
  partyType: string;
  memo: string;
}

interface HeaderValues {
  kind: string;
  accountingDate: string;
  memo: string;
  autoReverseOn: string;
}

const emptyLine = (): LineValues => ({
  glAccountId: '',
  side: 'debit',
  currency: 'NPR',
  amount: '',
  fxRate: '',
  partyId: '',
  partyType: '',
  memo: '',
});

function defaultPartyType(account: GlAccountDto | undefined): string {
  if (!account?.isControl) return '';
  const customer = account.roles.some((role) => CUSTOMER_ROLES.has(role));
  const vendor = account.roles.some((role) => VENDOR_ROLES.has(role));
  if (customer === vendor) return '';
  return customer ? 'customer' : 'vendor';
}

function ManualJournalFilterControls({ status, kind }: { status: string; kind: string }) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <Field label="Status">
        {(control) => (
          <Select
            {...control}
            name="status"
            value={status}
            onChange={(event) => setParam('status', event.target.value)}
          >
            <option value="">All statuses</option>
            {MANUAL_JOURNAL_STATUSES.map((value) => (
              <option key={value} value={value}>
                {statusLabel(value)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Kind">
        {(control) => (
          <Select
            {...control}
            name="kind"
            value={kind}
            onChange={(event) => setParam('kind', event.target.value)}
          >
            <option value="">All kinds</option>
            {MANUAL_JOURNAL_KINDS.map((value) => (
              <option key={value} value={value}>
                {kindLabel(value)}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </>
  );
}

export function ManualJournalFilters({
  status,
  kind,
  rows,
}: {
  status: string;
  kind: string;
  rows: number;
}) {
  return (
    <FilterBar preserve={{ rows: String(rows) }}>
      <ManualJournalFilterControls status={status} kind={kind} />
    </FilterBar>
  );
}

export function ManualJournalForm({
  mode,
  journal,
  accounts,
  idempotencyKey,
}: {
  mode: 'create' | 'edit';
  journal?: ManualJournalDetailDto;
  accounts: readonly GlAccountDto[];
  idempotencyKey: string;
}) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState<ManualJournalFormState, FormData>(
    mode === 'create' ? createManualJournalAction : updateManualJournalAction,
    initialManualJournalFormState(idempotencyKey),
  );
  const initial = journal === undefined ? null : valuesFromJournal(journal);
  const [header, setHeader] = useState<HeaderValues>(() => ({
    kind: initial?.kind ?? 'adjustment',
    accountingDate: initial?.accountingDate ?? '',
    memo: initial?.memo ?? '',
    autoReverseOn: initial?.autoReverseOn ?? '',
  }));
  const [lines, setLines] = useState<LineValues[]>(
    () => initial?.lines.map((line) => ({ ...line })) ?? [emptyLine(), emptyLine()],
  );
  const picker = useExclusiveOpen();
  const wrapRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const handledKey = useRef<string | null>(null);
  useFocusOnProblem(state, wrapRef, summaryRef);

  useEffect(() => {
    if (!state.done || handledKey.current === state.key) return;
    handledKey.current = state.key;
    toast.success('Draft saved');
    router.refresh();
  }, [router, state.done, state.key]);

  const errors = state.errors ?? {};
  const setHeaderValue = (name: keyof HeaderValues, value: string) =>
    setHeader((current) => ({ ...current, [name]: value }));
  const setLineValue = (index: number, name: keyof LineValues, value: string) =>
    setLines((current) =>
      current.map((line, at) => (at === index ? { ...line, [name]: value } : line)),
    );
  const totals = formTotals(lines);
  const accountOptions: readonly ComboboxOption[] = accounts.map((account) => ({
    id: account.id,
    label: `${account.code} ${account.name}`,
    searchText: `${account.code} ${account.name}`,
  }));

  return (
    <div ref={wrapRef}>
      <form action={formAction} noValidate>
        <input type="hidden" name="idempotencyKey" value={state.key} />
        {mode === 'edit' && journal ? (
          <>
            <input type="hidden" name="id" value={journal.id} />
            <input type="hidden" name="expectedVersion" value={journal.version} />
          </>
        ) : null}
        {state.error ? (
          <Alert
            ref={summaryRef}
            tabIndex={-1}
            tone="error"
            role="alert"
            actions={
              state.reload ? (
                <LinkButton href={journal ? `${LIST_PATH}/${journal.id}` : LIST_PATH}>
                  Reload this page
                </LinkButton>
              ) : null
            }
          >
            {state.error}
          </Alert>
        ) : null}
        {errors.lines ? <p role="alert">{errors.lines}</p> : null}

        <Panel title="Journal details">
          <div
            style={{
              display: 'grid',
              gap: 16,
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
            }}
          >
            <Field label="Kind" error={errors.kind}>
              {(control) => (
                <Select
                  {...control}
                  name="kind"
                  value={header.kind}
                  onChange={(event) => setHeaderValue('kind', event.target.value)}
                  required
                  disabled={pending}
                >
                  <option value="adjustment">Adjustment</option>
                  <option value="accrual">Accrual</option>
                  <option value="reclass">Reclassification</option>
                </Select>
              )}
            </Field>
            <Field label="Journal date" error={errors.accountingDate}>
              {(control) => (
                <DatePicker
                  {...control}
                  name="accountingDate"
                  value={header.accountingDate}
                  onChange={(value) => setHeaderValue('accountingDate', value)}
                  required
                  disabled={pending}
                />
              )}
            </Field>
            <Field
              label="Reverse automatically on"
              optional
              help="Stored on the journal. Reverse it from its page on that day."
              error={errors.autoReverseOn}
            >
              {(control) => (
                <DatePicker
                  {...control}
                  name="autoReverseOn"
                  value={header.autoReverseOn}
                  onChange={(value) => setHeaderValue('autoReverseOn', value)}
                  disabled={pending}
                />
              )}
            </Field>
            <Field label="Memo" error={errors.memo}>
              {(control) => (
                <Textarea
                  {...control}
                  name="memo"
                  value={header.memo}
                  onChange={(event) => setHeaderValue('memo', event.target.value)}
                  maxLength={500}
                  rows={3}
                  required
                  disabled={pending}
                />
              )}
            </Field>
          </div>
        </Panel>

        <Panel title="Lines">
          <div style={{ display: 'grid', gap: 20 }}>
            {lines.map((line, index) => {
              const account = accounts.find((item) => item.id === line.glAccountId);
              const prefix = `line:${index}:`;
              return (
                <fieldset
                  key={index}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 12,
                    padding: 16,
                  }}
                >
                  <legend>Line {index + 1}</legend>
                  <input
                    type="hidden"
                    name={`${prefix}isControl`}
                    value={account?.isControl ? 'true' : 'false'}
                  />
                  <div
                    style={{
                      display: 'grid',
                      gap: 16,
                      gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
                    }}
                  >
                    <Field label="Account" error={errors[`${prefix}glAccountId`]}>
                      {(control) => (
                        <>
                          <input
                            type="hidden"
                            name={`${prefix}glAccountId`}
                            value={line.glAccountId}
                          />
                          <Combobox
                            {...control}
                            options={accountOptions}
                            value={line.glAccountId}
                            onChange={(id) => {
                              const selected = accounts.find((item) => item.id === id);
                              setLines((current) =>
                                current.map((value, at) =>
                                  at === index
                                    ? {
                                        ...value,
                                        glAccountId: id,
                                        partyType: defaultPartyType(selected),
                                      }
                                    : value,
                                ),
                              );
                            }}
                            open={picker.isOpen(`account-${index}`)}
                            onOpenChange={(open) => picker.setOpen(`account-${index}`, open)}
                            placeholder="Search by code or name"
                            emptyText="No active postable accounts."
                            noMatchText="No account matches. Search by code or name."
                            disabled={pending}
                          />
                        </>
                      )}
                    </Field>
                    <Field label="Debit or credit" error={errors[`${prefix}side`]}>
                      {(control) => (
                        <Select
                          {...control}
                          name={`${prefix}side`}
                          value={line.side}
                          onChange={(event) => setLineValue(index, 'side', event.target.value)}
                          disabled={pending}
                        >
                          <option value="debit">Debit</option>
                          <option value="credit">Credit</option>
                        </Select>
                      )}
                    </Field>
                    <Field label="Currency" error={errors[`${prefix}currency`]}>
                      {(control) => (
                        <Select
                          {...control}
                          name={`${prefix}currency`}
                          value={line.currency}
                          onChange={(event) => setLineValue(index, 'currency', event.target.value)}
                          disabled={pending}
                        >
                          <option value="NPR">NPR</option>
                          <option value="INR">INR</option>
                          <option value="USD">USD</option>
                        </Select>
                      )}
                    </Field>
                    <Field label="Amount" error={errors[`${prefix}amount`]}>
                      {(control) => (
                        <MoneyInput
                          {...control}
                          name={`${prefix}amount`}
                          value={line.amount}
                          onValueChange={(value) => setLineValue(index, 'amount', value)}
                          currency={line.currency as 'NPR' | 'INR' | 'USD'}
                          min="0.01"
                          required
                          disabled={pending}
                        />
                      )}
                    </Field>
                    {line.currency !== 'NPR' ? (
                      <Field label="Rate" error={errors[`${prefix}fxRate`]}>
                        {(control) => (
                          <Input
                            {...control}
                            name={`${prefix}fxRate`}
                            inputMode="decimal"
                            value={line.fxRate}
                            onChange={(event) => setLineValue(index, 'fxRate', event.target.value)}
                            required
                            disabled={pending}
                          />
                        )}
                      </Field>
                    ) : null}
                    {account?.isControl ? (
                      <>
                        <Field label="Party type" error={errors[`${prefix}partyType`]}>
                          {(control) => (
                            <Select
                              {...control}
                              name={`${prefix}partyType`}
                              value={line.partyType}
                              onChange={(event) =>
                                setLineValue(index, 'partyType', event.target.value)
                              }
                              required
                              disabled={pending}
                            >
                              <option value="">Choose a type</option>
                              <option value="customer">Customer</option>
                              <option value="vendor">Vendor</option>
                            </Select>
                          )}
                        </Field>
                        <Field
                          label="Customer or vendor id"
                          help="Needed on a control account"
                          error={errors[`${prefix}partyId`]}
                        >
                          {(control) => (
                            <Input
                              {...control}
                              name={`${prefix}partyId`}
                              value={line.partyId}
                              onChange={(event) =>
                                setLineValue(index, 'partyId', event.target.value)
                              }
                              required
                              disabled={pending}
                            />
                          )}
                        </Field>
                      </>
                    ) : null}
                    <Field label="Memo" optional error={errors[`${prefix}memo`]}>
                      {(control) => (
                        <Input
                          {...control}
                          name={`${prefix}memo`}
                          value={line.memo}
                          onChange={(event) => setLineValue(index, 'memo', event.target.value)}
                          maxLength={300}
                          disabled={pending}
                        />
                      )}
                    </Field>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="small"
                    aria-label={`Remove line ${index + 1}`}
                    onClick={() => setLines((current) => current.filter((_, at) => at !== index))}
                    disabled={pending}
                  >
                    <Icon name="x" size={16} />
                  </Button>
                </fieldset>
              );
            })}
            {lines.length < MAX_LINES ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => setLines((current) => [...current, emptyLine()])}
                disabled={pending}
              >
                Add line
              </Button>
            ) : null}
          </div>
          <input type="hidden" name="lineCount" value={lines.length} />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, marginTop: 20 }}>
            <span>Debit {totals.debitNpr} NPR</span>
            <span>Credit {totals.creditNpr} NPR</span>
            <span>
              Difference{' '}
              <strong
                aria-live="polite"
                style={
                  totals.differenceNpr === '0.00'
                    ? undefined
                    : { color: 'var(--color-warning-text, #8a4b00)' }
                }
              >
                {totals.differenceNpr} NPR
              </strong>
            </span>
          </div>
        </Panel>

        <Button type="submit" variant="primary" disabled={pending} aria-busy={pending || undefined}>
          Save draft
        </Button>
      </form>
    </div>
  );
}

export function ManualJournalCommandButtons({
  journal,
  submitKey,
  discardKey,
}: {
  journal: ManualJournalDetailDto;
  submitKey: string;
  discardKey: string;
}) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <TransactionFormDialog<ManualJournalFormState>
        trigger="Submit"
        title="Submit this journal for approval"
        description="The journal will be checked and sent to the required approvers."
        submit="Submit"
        successMessage="Sent for approval"
        initial={initialManualJournalFormState(submitKey)}
        action={submitManualJournalAction}
        reloadHref={`${LIST_PATH}/${journal.id}`}
      >
        {() => (
          <>
            <input type="hidden" name="id" value={journal.id} />
            <input type="hidden" name="expectedVersion" value={journal.version} />
          </>
        )}
      </TransactionFormDialog>
      <TransactionFormDialog<ManualJournalFormState>
        trigger="Discard"
        destructive
        title="Discard this draft"
        description="This draft will be marked as discarded and cannot be edited again."
        submit="Discard"
        successMessage="Draft discarded"
        initial={initialManualJournalFormState(discardKey)}
        action={discardManualJournalAction}
        reloadHref={`${LIST_PATH}/${journal.id}`}
      >
        {() => (
          <>
            <input type="hidden" name="id" value={journal.id} />
            <input type="hidden" name="expectedVersion" value={journal.version} />
          </>
        )}
      </TransactionFormDialog>
    </div>
  );
}

export function ManualJournalReverseDialog({
  journal,
  idempotencyKey,
}: {
  journal: ManualJournalDetailDto;
  idempotencyKey: string;
}) {
  const todayKathmandu = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(
    new Date(),
  );
  const [date, setDate] = useState(todayKathmandu);
  const [reason, setReason] = useState('');
  return (
    <TransactionFormDialog<ManualJournalFormState>
      trigger="Reverse"
      title="Reverse this journal"
      description="A reversal copies the journal with every debit and credit swapped, then sends it for approval."
      submit="Reverse"
      successMessage="Reversal sent for approval"
      initial={initialManualJournalFormState(idempotencyKey)}
      action={reverseManualJournalAction}
      reloadHref={`${LIST_PATH}/${journal.id}`}
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={journal.id} />
          <input type="hidden" name="expectedVersion" value={journal.version} />
          <Field label="Reversal date" error={state.errors?.accountingDate}>
            {(control) => (
              <DatePicker
                {...control}
                name="accountingDate"
                value={date}
                onChange={setDate}
                required
              />
            )}
          </Field>
          <Field label="Reason" error={state.errors?.reason}>
            {(control) => (
              <Textarea
                {...control}
                name="reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
                rows={3}
                required
              />
            )}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}

function statusLabel(status: string): string {
  return STATUS_LABEL[status as keyof typeof STATUS_LABEL] ?? status;
}

function kindLabel(kind: string): string {
  return KIND_LABEL[kind as keyof typeof KIND_LABEL] ?? kind;
}

const STATUS_LABEL = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  posted: 'Posted',
  rejected: 'Rejected',
  discarded: 'Discarded',
  reversed: 'Reversed',
} as const;

const KIND_LABEL = {
  adjustment: 'Adjustment',
  accrual: 'Accrual',
  reclass: 'Reclassification',
  opening: 'Opening balances',
} as const;
