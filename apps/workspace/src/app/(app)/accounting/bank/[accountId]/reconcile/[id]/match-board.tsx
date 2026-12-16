'use client';

import { useActionState, useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  BankMatchSuggestionDto,
  BankReconciliationDetailDto,
  BankReconciliationBookLineDto,
  BankStatementLineDto,
} from '@bos/contracts';
import { useRouter } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { toast } from '@/components/ui/toast';

import {
  excludeStatementLineAction,
  matchReconciliationAction,
  unmatchReconciliationAction,
} from '../../../reconciliations/actions';
import { initialReconciliationFormState } from '../../../reconciliations/_lib/state';
import type { ReconciliationFormState } from '../../../reconciliations/_lib/state';

import styles from './match-board.module.css';

type ErrorHandler = (message: string) => void;

function cents(amount: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(amount);
  if (!match) return 0n;
  const absolute = BigInt(match[2]!) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  return match[1] === '-' ? -absolute : absolute;
}

function displayCents(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = (absolute / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (absolute % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function statementAmount(line: BankStatementLineDto): bigint {
  return cents(line.credit) - cents(line.debit);
}

function bookAmount(line: BankReconciliationBookLineDto): bigint {
  return cents(line.moneyIn) - cents(line.moneyOut);
}

function stableKey(id: string): string {
  return `recon-${id.replace(/[^A-Za-z0-9-]/g, '')}`;
}

function MatchActionForm({
  reconciliationId,
  expectedVersion,
  statementLineIds,
  journalLineIds,
  idempotencyKey,
  label,
  variant,
  disabled,
  onError,
  onClearError,
}: {
  reconciliationId: string;
  expectedVersion: number;
  statementLineIds: readonly string[];
  journalLineIds: readonly string[];
  idempotencyKey?: string;
  label: 'Match' | 'Accept';
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
  onError: ErrorHandler;
  onClearError: () => void;
}) {
  const generated = stableKey(useId());
  const initialKey = idempotencyKey ?? generated;
  const router = useRouter();
  const [state, action, pending] = useActionState<ReconciliationFormState, FormData>(
    matchReconciliationAction,
    initialReconciliationFormState(initialKey),
  );
  const handledKey = useRef<string | null>(null);

  useEffect(() => {
    if (state.error) onError(state.error);
    if (state.done && handledKey.current !== state.key) {
      handledKey.current = state.key;
      toast.success(label === 'Match' ? 'Lines matched' : 'Suggested lines matched');
      router.refresh();
    }
  }, [label, onError, router, state.done, state.error, state.key]);

  return (
    <form noValidate action={action} onSubmit={onClearError} className={styles.actionForm}>
      <input type="hidden" name="id" value={reconciliationId} />
      <input type="hidden" name="expectedVersion" value={expectedVersion} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {statementLineIds.map((id) => (
        <input key={`statement-${id}`} type="hidden" name="statementLineIds" value={id} />
      ))}
      {journalLineIds.map((id) => (
        <input key={`book-${id}`} type="hidden" name="journalLineIds" value={id} />
      ))}
      <Button
        type="submit"
        size={label === 'Accept' ? 'small' : undefined}
        variant={variant}
        disabled={pending || disabled}
      >
        {pending ? (label === 'Match' ? 'Matching…' : 'Accepting…') : label}
      </Button>
    </form>
  );
}

function UnmatchActionForm({
  reconciliationId,
  expectedVersion,
  groupId,
  onError,
  onClearError,
}: {
  reconciliationId: string;
  expectedVersion: number;
  groupId: string;
  onError: ErrorHandler;
  onClearError: () => void;
}) {
  const generated = stableKey(useId());
  const router = useRouter();
  const [state, action, pending] = useActionState<ReconciliationFormState, FormData>(
    unmatchReconciliationAction,
    initialReconciliationFormState(generated),
  );
  const handledKey = useRef<string | null>(null);

  useEffect(() => {
    if (state.error) onError(state.error);
    if (state.done && handledKey.current !== state.key) {
      handledKey.current = state.key;
      toast.success('Match removed');
      router.refresh();
    }
  }, [onError, router, state.done, state.error, state.key]);

  return (
    <form noValidate action={action} onSubmit={onClearError} className={styles.actionForm}>
      <input type="hidden" name="id" value={reconciliationId} />
      <input type="hidden" name="expectedVersion" value={expectedVersion} />
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <Button type="submit" size="small" variant="tertiary" disabled={pending}>
        {pending ? 'Unmatching…' : 'Unmatch'}
      </Button>
    </form>
  );
}

function ExcludeLineDialog({
  rec,
  line,
  onError,
  onClearError,
}: {
  rec: BankReconciliationDetailDto;
  line: BankStatementLineDto;
  onError: ErrorHandler;
  onClearError: () => void;
}) {
  const generated = stableKey(useId());
  const action = async (previous: ReconciliationFormState, form: FormData) => {
    onClearError();
    const result = await excludeStatementLineAction(previous, form);
    if (result.error) onError(result.error);
    return result;
  };

  return (
    <TransactionFormDialog
      trigger="Exclude"
      title="Exclude this statement line"
      description="Record why this statement line does not belong in the reconciliation."
      submit="Exclude"
      successMessage="Statement line excluded"
      initial={initialReconciliationFormState(generated)}
      action={action}
      reloadHref={`/accounting/bank/${rec.bankAccountId}/reconcile/${rec.id}`}
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={rec.id} />
          <input type="hidden" name="expectedVersion" value={rec.version} />
          <input type="hidden" name="statementLineId" value={line.id} />
          <Field label="Reason" error={state.errors?.reason}>
            {(control) => <Input name="reason" required maxLength={300} {...control} />}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}

function StatementRow({
  rec,
  line,
  groupId,
  suggestion,
  suggestedBooks,
  canEdit,
  selected,
  toggle,
  onError,
  onClearError,
}: {
  rec: BankReconciliationDetailDto;
  line: BankStatementLineDto;
  groupId: string | undefined;
  suggestion: BankMatchSuggestionDto | undefined;
  suggestedBooks: BankReconciliationBookLineDto[];
  canEdit: boolean;
  selected: boolean;
  toggle: (id: string) => void;
  onError: ErrorHandler;
  onClearError: () => void;
}) {
  const unmatched = line.matchState === 'unmatched';
  const suggestionAvailable =
    canEdit &&
    unmatched &&
    suggestedBooks.length > 0 &&
    suggestedBooks.every((book) => !book.matched);
  const suggestionName = suggestedBooks[0]?.sourceNumber ?? suggestedBooks[0]?.date;

  return (
    <li className={styles.line}>
      <div className={styles.rowHeading}>
        {canEdit && unmatched ? (
          <span className={styles.checkbox}>
            <Checkbox
              aria-label={`Select statement line ${line.description}`}
              checked={selected}
              onCheckedChange={() => toggle(line.id)}
            />
          </span>
        ) : null}
        <time dateTime={line.txnDate} className={styles.date}>
          {line.txnDate}
        </time>
        <strong>{line.description}</strong>
      </div>
      <p className={styles.secondary}>Reference: {line.reference ?? '—'}</p>
      <p className={styles.money}>
        Money in {displayCents(cents(line.credit))} · Money out {displayCents(cents(line.debit))}
      </p>
      {groupId ? <span className={styles.status}>Matched</span> : null}
      {line.matchState === 'excluded' ? (
        <span className={styles.status}>
          Excluded: {line.excludedReason ?? 'No reason recorded'}
        </span>
      ) : null}
      {canEdit && groupId ? (
        <UnmatchActionForm
          reconciliationId={rec.id}
          expectedVersion={rec.version}
          groupId={groupId}
          onError={onError}
          onClearError={onClearError}
        />
      ) : null}
      {canEdit && unmatched ? (
        <div className={styles.rowActions}>
          <ExcludeLineDialog rec={rec} line={line} onError={onError} onClearError={onClearError} />
          {suggestion && suggestionName ? (
            <div className={styles.suggestion}>
              <span>Suggested: {suggestionName}</span>
              {suggestionAvailable ? (
                <MatchActionForm
                  reconciliationId={rec.id}
                  expectedVersion={rec.version}
                  statementLineIds={[line.id]}
                  journalLineIds={suggestion.journalLineIds}
                  label="Accept"
                  variant="secondary"
                  onError={onError}
                  onClearError={onClearError}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : suggestion && suggestionName ? (
        <p className={styles.secondary}>Suggested: {suggestionName}</p>
      ) : null}
    </li>
  );
}

function BookRow({
  rec,
  line,
  groupId,
  canEdit,
  selected,
  toggle,
  onError,
  onClearError,
}: {
  rec: BankReconciliationDetailDto;
  line: BankReconciliationBookLineDto;
  groupId: string | undefined;
  canEdit: boolean;
  selected: boolean;
  toggle: (id: string) => void;
  onError: ErrorHandler;
  onClearError: () => void;
}) {
  return (
    <li className={styles.line}>
      <div className={styles.rowHeading}>
        {canEdit && !line.matched ? (
          <span className={styles.checkbox}>
            <Checkbox
              aria-label={`Select book line ${line.sourceNumber ?? line.sourceType}`}
              checked={selected}
              onCheckedChange={() => toggle(line.journalLineId)}
            />
          </span>
        ) : null}
        <time dateTime={line.date} className={styles.date}>
          {line.date}
        </time>
        <strong>{line.sourceNumber ?? line.sourceType}</strong>
      </div>
      <p className={styles.secondary}>Memo: {line.memo ?? '—'}</p>
      <p className={styles.money}>
        Money in {displayCents(cents(line.moneyIn))} · Money out{' '}
        {displayCents(cents(line.moneyOut))}
      </p>
      {groupId || line.matched ? <span className={styles.status}>Matched</span> : null}
      {canEdit && groupId ? (
        <UnmatchActionForm
          reconciliationId={rec.id}
          expectedVersion={rec.version}
          groupId={groupId}
          onError={onError}
          onClearError={onClearError}
        />
      ) : null}
    </li>
  );
}

export function MatchBoard({
  rec,
  canEdit,
  idempotencyKey,
}: {
  rec: BankReconciliationDetailDto;
  canEdit: boolean;
  idempotencyKey: string;
}) {
  const [selectedStatementIds, setSelectedStatementIds] = useState<string[]>([]);
  const [selectedJournalIds, setSelectedJournalIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const onError = useCallback((message: string) => setError(message), []);
  const onClearError = useCallback(() => setError(null), []);

  const selectedStatementTotal = selectedStatementIds.reduce((total, id) => {
    const line = rec.statementLines.find((row) => row.id === id);
    return total + (line === undefined ? 0n : statementAmount(line));
  }, 0n);
  const selectedBookTotal = selectedJournalIds.reduce((total, id) => {
    const line = rec.bookLines.find((row) => row.journalLineId === id);
    return total + (line === undefined ? 0n : bookAmount(line));
  }, 0n);
  const canMatch =
    selectedStatementIds.length > 0 &&
    selectedJournalIds.length > 0 &&
    selectedStatementTotal === selectedBookTotal;
  const statementGroups = new Map<string, string>();
  const bookGroups = new Map<string, string>();
  for (const group of rec.groups) {
    for (const id of group.statementLineIds) statementGroups.set(id, group.id);
    for (const id of group.journalLineIds) bookGroups.set(id, group.id);
  }
  const suggestions = new Map(
    rec.suggestions.map((suggestion) => [suggestion.statementLineId, suggestion]),
  );
  const booksById = new Map(rec.bookLines.map((line) => [line.journalLineId, line]));

  const toggleStatement = (id: string) =>
    setSelectedStatementIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  const toggleBook = (id: string) =>
    setSelectedJournalIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );

  return (
    <section className={styles.board} aria-label="Reconciliation match board">
      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
      <div className={styles.columns}>
        <Panel title="Statement lines">
          {rec.statementLines.length === 0 ? (
            <p>No statement lines up to this date. Import a statement first.</p>
          ) : (
            <ul className={styles.list}>
              {rec.statementLines.map((line) => {
                const suggestion = suggestions.get(line.id);
                const suggestedBooks = (suggestion?.journalLineIds ?? [])
                  .map((id) => booksById.get(id))
                  .filter((book): book is BankReconciliationBookLineDto => book !== undefined);
                return (
                  <StatementRow
                    key={line.id}
                    rec={rec}
                    line={line}
                    groupId={statementGroups.get(line.id)}
                    suggestion={suggestion}
                    suggestedBooks={suggestedBooks}
                    canEdit={canEdit}
                    selected={selectedStatementIds.includes(line.id)}
                    toggle={toggleStatement}
                    onError={onError}
                    onClearError={onClearError}
                  />
                );
              })}
            </ul>
          )}
        </Panel>
        <Panel title="Book lines">
          {rec.bookLines.length === 0 ? (
            <p>No book lines up to this date.</p>
          ) : (
            <ul className={styles.list}>
              {rec.bookLines.map((line) => (
                <BookRow
                  key={line.journalLineId}
                  rec={rec}
                  line={line}
                  groupId={bookGroups.get(line.journalLineId)}
                  canEdit={canEdit}
                  selected={selectedJournalIds.includes(line.journalLineId)}
                  toggle={toggleBook}
                  onError={onError}
                  onClearError={onClearError}
                />
              ))}
            </ul>
          )}
        </Panel>
      </div>
      {canEdit ? (
        <div className={styles.selection}>
          <p aria-live="polite">
            Selected: statement {displayCents(selectedStatementTotal)} · book{' '}
            {displayCents(selectedBookTotal)}
          </p>
          <MatchActionForm
            reconciliationId={rec.id}
            expectedVersion={rec.version}
            statementLineIds={selectedStatementIds}
            journalLineIds={selectedJournalIds}
            idempotencyKey={idempotencyKey}
            label="Match"
            disabled={!canMatch}
            onError={onError}
            onClearError={onClearError}
          />
        </div>
      ) : null}
    </section>
  );
}
