'use client';

import {
  EMAIL_LABELS,
  EmailSchema,
  MAX_PARTY_EMAILS,
  type EmailLabel,
  type PartyEmailInput,
} from '@bos/contracts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { Button } from './button';
import { Radio, RadioGroup } from './checkbox';
import styles from './email-list-input.module.css';
import { Input } from './field';
import { Icon } from './icon';
import { Select } from './select';
import { useFormReset } from './use-form-reset';

/** One email row as the list holds it, complete or not. */
export interface EmailRowState {
  key: string;
  email: string;
  label: EmailLabel | null;
  isPrimary: boolean;
}

export interface EmailListInputProps {
  defaultValue?: readonly PartyEmailInput[] | undefined;
  /** Complete, valid emails only, in order, with exactly one primary when any. */
  onChange?: ((emails: PartyEmailInput[]) => void) | undefined;
  name?: string | undefined;
  /** Server errors by row position when they arrive (`emails.1.email`). */
  rowErrors?: readonly (ReactNode | undefined)[] | undefined;
  /** An error about the whole list. */
  error?: ReactNode | undefined;
  maxRows?: number | undefined;
  showLabels?: boolean | undefined;
  noun?: string | undefined;
  disabled?: boolean | undefined;
  'aria-labelledby'?: string | undefined;
  'aria-describedby'?: string | undefined;
  className?: string | undefined;
}

const labelText = (label: EmailLabel) => `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
const validEmail = (text: string) => EmailSchema.safeParse(text).success;

function makeBlankRow(key: string, isPrimary: boolean): EmailRowState {
  return { key, email: '', label: null, isPrimary };
}

function startRows(
  given: readonly PartyEmailInput[] | undefined,
  keyOf: (index: number) => string,
  limit: number,
): EmailRowState[] {
  const emails = (given ?? []).slice(0, limit);
  if (emails.length === 0) return [makeBlankRow(keyOf(0), true)];
  const primary = Math.max(
    0,
    emails.findIndex((email) => email.isPrimary),
  );
  return emails.map((email, index) => ({
    key: keyOf(index),
    email: email.email,
    label: email.label ?? null,
    isPrimary: index === primary,
  }));
}

function bindErrors(
  source: readonly (ReactNode | undefined)[] | undefined,
  rows: readonly EmailRowState[],
): {
  source: readonly (ReactNode | undefined)[] | undefined;
  byKey: ReadonlyMap<string, ReactNode>;
} {
  const byKey = new Map<string, ReactNode>();
  rows.forEach((row, index) => {
    const found = source?.[index];
    if (found !== undefined && found !== null && found !== false && found !== '')
      byKey.set(row.key, found);
  });
  return { source, byKey };
}

function sameErrors(
  a: readonly (ReactNode | undefined)[] | undefined,
  b: readonly (ReactNode | undefined)[] | undefined,
): boolean {
  if (a === b) return true;
  const length = Math.max(a?.length ?? 0, b?.length ?? 0);
  for (let index = 0; index < length; index += 1)
    if (!Object.is(a?.[index], b?.[index])) return false;
  return true;
}

/**
 * A person's email addresses: up to five rows, each with an optional label and one marked primary. Rows can be
 * added, removed and moved up or down. Mirrors PhoneListInput: `onChange` reports only complete, valid addresses and
 * a row with an invalid or repeated address stops the submit with its own message.
 */
export function EmailListInput({
  defaultValue,
  onChange,
  name,
  rowErrors,
  error,
  maxRows = MAX_PARTY_EMAILS,
  showLabels = true,
  noun = 'Email',
  disabled,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
  className,
}: EmailListInputProps) {
  const base = useId();
  const limit = Math.min(maxRows, MAX_PARTY_EMAILS);
  const rootRef = useRef<HTMLDivElement>(null);
  const counter = useRef(0);
  const nextKey = () => {
    counter.current += 1;
    return `${base}-row${counter.current}`;
  };
  const [rows, setRows] = useState<EmailRowState[]>(() =>
    startRows(defaultValue, (index) => `${base}-start${index}`, limit),
  );
  const [bound, setBound] = useState(() => bindErrors(rowErrors, rows));
  if (!sameErrors(bound.source, rowErrors)) setBound(bindErrors(rowErrors, rows));
  const [announcement, setAnnouncement] = useState('');
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [submitStopped, setSubmitStopped] = useState(false);
  const pendingFocus = useRef<{ key: string; target: 'email' | 'up' | 'down' } | null>(null);

  useLayoutEffect(() => {
    const want = pendingFocus.current;
    const root = rootRef.current;
    if (want === null || !root) return;
    pendingFocus.current = null;
    const row = root.querySelector(`[data-row="${CSS.escape(want.key)}"]`);
    if (!row) return;
    if (want.target === 'email') {
      row.querySelector<HTMLInputElement>('input[type="email"]')?.focus();
      return;
    }
    const wanted = row.querySelector<HTMLButtonElement>(`[data-action="${want.target}"]`);
    const other = row.querySelector<HTMLButtonElement>(
      `[data-action="${want.target === 'up' ? 'down' : 'up'}"]`,
    );
    (wanted && !wanted.disabled ? wanted : other)?.focus();
  });

  const update = (key: string, patch: (row: EmailRowState) => Partial<EmailRowState>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch(row) } : row)));

  function setPrimary(key: string) {
    setRows((current) => current.map((row) => ({ ...row, isPrimary: row.key === key })));
  }

  function move(key: string, step: -1 | 1) {
    pendingFocus.current = { key, target: step === -1 ? 'up' : 'down' };
    const from = rows.findIndex((row) => row.key === key);
    const to = from + step;
    if (from !== -1 && to >= 0 && to < rows.length) {
      setAnnouncement((previous) => {
        const text = `${noun} ${from + 1} moved to position ${to + 1}.`;
        return previous === text ? `${text}\u00a0` : text;
      });
    }
    setRows((current) => {
      const fromIndex = current.findIndex((row) => row.key === key);
      const toIndex = fromIndex + step;
      if (fromIndex === -1 || toIndex < 0 || toIndex >= current.length) return current;
      const next = [...current];
      [next[fromIndex], next[toIndex]] = [next[toIndex]!, next[fromIndex]!];
      return next;
    });
  }

  function remove(key: string) {
    const index = rows.findIndex((row) => row.key === key);
    const left = rows.filter((row) => row.key !== key);
    if (left.length === 0) {
      const fresh = makeBlankRow(nextKey(), true);
      pendingFocus.current = { key: fresh.key, target: 'email' };
      setRows([fresh]);
      return;
    }
    const next = left.some((row) => row.isPrimary)
      ? left
      : left.map((row, at) => ({ ...row, isPrimary: at === 0 }));
    const neighbour = next[Math.min(index, next.length - 1)]!;
    pendingFocus.current = { key: neighbour.key, target: 'email' };
    setRows(next);
  }

  function add() {
    if (rows.length >= limit) return;
    const fresh = makeBlankRow(nextKey(), rows.length === 0);
    pendingFocus.current = { key: fresh.key, target: 'email' };
    setRows([...rows, fresh]);
  }

  useFormReset(rootRef, () => {
    setRows(startRows(defaultValue, () => nextKey(), limit));
    setTouched(new Set());
    setSubmitStopped(false);
    setBound({ source: [], byKey: new Map() });
  });

  // What the form sees: valid addresses (each once), the rows that stop a save, and the primary email.
  const seen = new Map<string, number>();
  const problems: { index: number; key: string; message: string }[] = [];
  const valid: EmailRowState[] = [];
  rows.forEach((row, index) => {
    const email = row.email.trim();
    if (email === '') return;
    if (!validEmail(email)) {
      problems.push({
        index,
        key: row.key,
        message: 'Enter an email address like name@company.com.',
      });
      return;
    }
    const key = email.toLowerCase();
    if (seen.has(key)) {
      problems.push({ index, key: row.key, message: 'This email is already listed.' });
      return;
    }
    seen.set(key, index);
    valid.push(row);
  });
  const anyPrimary = valid.some((row) => row.isPrimary);
  const emails: PartyEmailInput[] = valid.map((row, at) => ({
    email: row.email.trim().toLowerCase(),
    ...(row.label !== null ? { label: row.label } : {}),
    isPrimary: anyPrimary ? row.isPrimary : at === 0,
  }));

  const emailsJson = JSON.stringify(emails);
  const problemsJson = JSON.stringify(problems);
  const lastEmails = useRef(emailsJson);
  const lastProblems = useRef(problemsJson);
  const latest = useRef({ onChange, emails, problems });
  useLayoutEffect(() => {
    latest.current = { onChange, emails, problems };
  });
  useEffect(() => {
    if (emailsJson === lastEmails.current) return;
    lastEmails.current = emailsJson;
    latest.current.onChange?.(latest.current.emails);
  }, [emailsJson]);
  useEffect(() => {
    if (problemsJson === lastProblems.current) return;
    lastProblems.current = problemsJson;
  }, [problemsJson]);
  useEffect(() => {
    const form = rootRef.current?.closest('form');
    if (!form) return;
    const guard = (event: Event) => {
      const problem = latest.current.problems[0];
      if (problem === undefined) return;
      const stopped = event.defaultPrevented;
      event.preventDefault();
      setSubmitStopped(true);
      if (!stopped) {
        rootRef.current
          ?.querySelector<HTMLInputElement>(
            `input[aria-label="${noun} ${problem.index + 1} address"]`,
          )
          ?.focus();
      }
    };
    form.addEventListener('submit', guard);
    return () => form.removeEventListener('submit', guard);
  }, [noun]);

  const full = rows.length >= limit;
  const single = rows.length === 1;
  const errorId = `${base}-error`;
  const limitId = `${base}-limit`;
  const groupDescribedBy = [describedBy, error ? errorId : undefined].filter(Boolean).join(' ');

  return (
    <div
      ref={rootRef}
      role="group"
      {...(labelledBy === undefined
        ? { 'aria-label': `${noun} addresses` }
        : { 'aria-labelledby': labelledBy })}
      {...(groupDescribedBy ? { 'aria-describedby': groupDescribedBy } : {})}
      className={[styles.root, className].filter(Boolean).join(' ')}
    >
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      <ol className={styles.rows}>
        {rows.map((row, index) => {
          const n = index + 1;
          const duplicate = problems.find(
            (problem) =>
              problem.key === row.key && problem.message === 'This email is already listed.',
          );
          const own = problems.find((problem) => problem.key === row.key)?.message;
          const rowError = bound.byKey.get(row.key) ?? duplicate?.message;
          const shownError = rowError ?? (touched.has(row.key) || submitStopped ? own : undefined);
          const rowErrorId = `${row.key}-error`;
          const blank = single && row.email.trim() === '';
          return (
            <li key={row.key} data-row={row.key} className={styles.row}>
              <div className={styles.email}>
                <Input
                  type="email"
                  aria-label={`${noun} ${n} address`}
                  placeholder="name@example.com"
                  autoComplete="off"
                  spellCheck={false}
                  {...(name ? { name: `${name}.${index}.email` } : {})}
                  value={row.email}
                  disabled={disabled === true}
                  {...(shownError ? { 'aria-describedby': rowErrorId, 'aria-invalid': true } : {})}
                  onChange={(event) => update(row.key, () => ({ email: event.target.value }))}
                  onBlur={() =>
                    setTouched((current) =>
                      current.has(row.key) ? current : new Set(current).add(row.key),
                    )
                  }
                />
                <p id={rowErrorId} className={styles.rowError}>
                  {shownError}
                </p>
              </div>
              <div className={styles.extras}>
                {showLabels ? (
                  <Select
                    aria-label={`${noun} ${n} label`}
                    {...(name ? { name: `${name}.${index}.label` } : {})}
                    className={styles.label}
                    value={row.label ?? ''}
                    disabled={disabled === true}
                    options={[
                      { value: '', label: 'No label' },
                      ...EMAIL_LABELS.map((label) => ({ value: label, label: labelText(label) })),
                    ]}
                    onChange={(event) => {
                      const next = event.target.value;
                      update(row.key, () => ({
                        label: (EMAIL_LABELS as readonly string[]).includes(next)
                          ? (next as EmailLabel)
                          : null,
                      }));
                    }}
                  />
                ) : null}
                <label className={styles.primary}>
                  <RadioGroup
                    neutral
                    name={`${name ?? base}.primary`}
                    value={row.isPrimary ? String(index) : ''}
                    disabled={disabled === true}
                    onValueChange={() => setPrimary(row.key)}
                  >
                    <Radio value={String(index)} aria-label={`${noun} ${n} primary`} />
                  </RadioGroup>
                  <span aria-hidden="true">Primary</span>
                </label>
                {name ? (
                  <input
                    type="hidden"
                    name={`${name}.${index}.isPrimary`}
                    value={row.isPrimary ? 'true' : 'false'}
                    disabled={disabled === true}
                  />
                ) : null}
                <div className={styles.actions}>
                  {single ? null : (
                    <>
                      <button
                        type="button"
                        className={styles.iconButton}
                        data-action="up"
                        aria-label={`Move ${noun.toLowerCase()} ${n} up`}
                        disabled={disabled === true || index === 0}
                        onClick={() => move(row.key, -1)}
                      >
                        <span className={styles.up}>
                          <Icon name="chevron-down" size={18} />
                        </span>
                      </button>
                      <button
                        type="button"
                        className={styles.iconButton}
                        data-action="down"
                        aria-label={`Move ${noun.toLowerCase()} ${n} down`}
                        disabled={disabled === true || index === rows.length - 1}
                        onClick={() => move(row.key, 1)}
                      >
                        <Icon name="chevron-down" size={18} />
                      </button>
                    </>
                  )}
                  {blank ? null : (
                    <button
                      type="button"
                      className={styles.iconButton}
                      data-action="remove"
                      aria-label={`Remove ${noun.toLowerCase()} ${n}`}
                      disabled={disabled === true}
                      onClick={() => remove(row.key)}
                    >
                      <Icon name="x" size={18} />
                    </button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <div className={styles.footer}>
        <Button
          type="button"
          variant="ghost"
          size="small"
          data-action="add"
          disabled={disabled === true || full}
          {...(full ? { 'aria-describedby': limitId } : {})}
          onClick={add}
        >
          <Icon name="plus" size={16} />
          Add email address
        </Button>
        {full ? (
          <span id={limitId} className={styles.limit}>
            Up to {limit} email addresses.
          </span>
        ) : null}
      </div>
      {error ? (
        <p id={errorId} className={styles.listError}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
