'use client';

import type { ContractVersionDto } from '@bos/contracts';
import { useActionState, useEffect, useId, useRef, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/field';

import { saveClausesAction, type ContractActionState } from '../[id]/actions';
import { useContractEditorGuard } from './contract-editor-guard';
import styles from './contracts.module.css';

export interface ClauseEditorProps {
  contractId: string;
  version: ContractVersionDto;
  editable: boolean;
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
}

/** The clauses of the current version: editable fields for a draft, a read-only list otherwise. */
export function ClauseEditor(props: ClauseEditorProps) {
  const { version } = props;
  if (!props.editable) {
    return (
      <div>
        {version.clausesEdited ? (
          <p className={styles.note}>The clauses differ from the template.</p>
        ) : null}
        <ol className={styles.clauses}>
          {version.clauses.map((clause) => (
            <li key={clause.key}>
              <h3 className={styles.clauseTitle}>{clause.title}</h3>
              <p className={styles.clauseBody}>{clause.body}</p>
            </li>
          ))}
        </ol>
      </div>
    );
  }
  return <ClauseForm {...props} />;
}

function ClauseForm({ contractId, version, idempotencyKey }: ClauseEditorProps) {
  const formId = useId();
  const [state, formAction, pending] = useActionState<ContractActionState, FormData>(
    saveClausesAction,
    { key: idempotencyKey },
  );
  // Controlled, so a refusal never wipes the text (React 19 resets uncontrolled fields).
  const [clauses, setClauses] = useState(() =>
    version.clauses.map((c) => ({ key: c.key, title: c.title, body: c.body })),
  );
  const { actionPending, setEditorBlocked } = useContractEditorGuard();
  const lastSavedKey = useRef<string | null>(null);
  const [originalVersion, setOriginalVersion] = useState(version.version);
  // Revalidation returns the canonical text after the save (including resolved merge fields).
  useEffect(() => {
    if (
      state.saved &&
      state.key !== lastSavedKey.current &&
      version.version !== originalVersion &&
      !pending
    ) {
      lastSavedKey.current = state.key;
      setOriginalVersion(version.version);
      setClauses(version.clauses.map((c) => ({ key: c.key, title: c.title, body: c.body })));
    }
  }, [state, version, pending, originalVersion]);
  const dirty = JSON.stringify(clauses) !== JSON.stringify(version.clauses);
  useEffect(() => {
    setEditorBlocked(dirty || pending);
  }, [dirty, pending, setEditorBlocked]);
  useEffect(() => () => setEditorBlocked(false), [setEditorBlocked]);
  const summaryRef = useRef<HTMLDivElement>(null);
  const change = (index: number, patch: { title?: string; body?: string }) =>
    setClauses((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <form
      noValidate
      id={formId}
      action={formAction}
      onSubmit={(e) => {
        if (actionPending) e.preventDefault();
      }}
    >
      <input type="hidden" name="contractId" value={contractId} />
      <input type="hidden" name="versionId" value={version.id} />
      <input type="hidden" name="expectedVersion" value={originalVersion} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <fieldset className={styles.form} disabled={pending || actionPending}>
        {state.error ? (
          <Alert
            ref={summaryRef}
            tabIndex={-1}
            tone="error"
            role="alert"
            actions={state.reload ? <a href={`/contracts/${contractId}`}>Reload</a> : null}
          >
            {state.error}
          </Alert>
        ) : null}
        {clauses.map((clause, i) => (
          <div key={clause.key} className={styles.clauseFields}>
            <input type="hidden" name={`clauses.${i}.key`} value={clause.key} />
            <Field label="Title">
              {(control) => (
                <Input
                  name={`clauses.${i}.title`}
                  value={clause.title}
                  onChange={(e) => change(i, { title: e.target.value })}
                  maxLength={200}
                  {...control}
                />
              )}
            </Field>
            <Field label="Text">
              {(control) => (
                <Textarea
                  name={`clauses.${i}.body`}
                  value={clause.body}
                  onChange={(e) => change(i, { body: e.target.value })}
                  rows={6}
                  maxLength={20000}
                  {...control}
                />
              )}
            </Field>
          </div>
        ))}
        <div className={styles.footer}>
          <Button
            type="submit"
            disabled={pending || actionPending}
            aria-busy={pending || undefined}
          >
            {pending ? 'Saving…' : 'Save'}
          </Button>
          {state.saved ? (
            <p className={styles.status} role="status">
              {state.saved}
            </p>
          ) : null}
        </div>
      </fieldset>
    </form>
  );
}
