'use client';

import type { ApprovalFact } from '@bos/contracts';
import { useState, useTransition, type ReactElement } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { DecimalInput, MoneyInput, PercentInput } from '@/components/ui/number-input';

import { tryWorkflowAction } from './actions';
import editorStyles from './editor.module.css';
import {
  approversText,
  initialTryItValues,
  planStepTarget,
  tryItFacts,
  tryItPayload,
  type TryItResult,
} from './try-it';
import styles from './workflows.module.css';

/** Try it: made-up facts in, the route a saved version and the version in use would plan out. Saves nothing. */
export function TryItPanel({
  workflowKey,
  documentType,
  version,
  publishedVersion,
  facts,
  people,
  groupNames,
}: {
  workflowKey: string;
  documentType: string;
  /** The saved version to try. */
  version: number;
  /** The version in use, tried beside it; null when none is published. */
  publishedVersion: number | null;
  facts: readonly ApprovalFact[];
  people: Readonly<Record<string, string>>;
  /** Group uuid to name (a planned step names its group by uuid). */
  groupNames: Readonly<Record<string, string>>;
}): ReactElement {
  const [values, setValues] = useState(() => initialTryItValues(facts));
  const [missing, setMissing] = useState<string[]>([]);
  const [result, setResult] = useState<TryItResult | null>(null);
  const [pending, startTransition] = useTransition();
  const asked = tryItFacts(facts);

  const set = (key: string, next: string) => {
    setValues((old) => ({ ...old, [key]: next }));
    setMissing((old) => old.filter((k) => k !== key));
  };

  function run() {
    const payload = tryItPayload(facts, values);
    if (!payload.ok) {
      setMissing(payload.missing);
      setResult(null);
      return;
    }
    setMissing([]);
    startTransition(async () => {
      setResult(
        await tryWorkflowAction({ documentType, version, publishedVersion, facts: payload.facts }),
      );
    });
  }

  return (
    <>
      <p className={styles.hint}>
        Enter made-up values to see the route version {version} would take. Nothing is saved and
        nobody is asked to approve.
      </p>
      <p className={styles.hint}>
        Steps that go to a department head or to a person named on the request show their fallback
        roles here. The person who raises a real request cannot approve it.
      </p>
      {asked.length === 0 ? (
        <p className={styles.hint}>
          This document type sends no facts, so every request takes the same route.
        </p>
      ) : (
        <div className={editorStyles.grid}>
          {asked.map((f) => (
            <Field
              key={f.key}
              label={f.label}
              error={missing.includes(f.key) ? 'Enter a value.' : undefined}
            >
              {(control) =>
                f.kind === 'money' ? (
                  <MoneyInput
                    {...control}
                    currency="NPR"
                    value={values[f.key] ?? ''}
                    onValueChange={(next) => set(f.key, next)}
                  />
                ) : f.kind === 'percent' ? (
                  <PercentInput
                    {...control}
                    value={values[f.key] ?? ''}
                    onValueChange={(next) => set(f.key, next)}
                  />
                ) : f.kind === 'number' ? (
                  <DecimalInput
                    {...control}
                    intDigits={12}
                    scale={2}
                    value={values[f.key] ?? ''}
                    onValueChange={(next) => set(f.key, next)}
                  />
                ) : f.kind === 'boolean' ? (
                  <Select
                    {...control}
                    value={values[f.key] ?? 'false'}
                    onChange={(e) => set(f.key, e.target.value)}
                  >
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </Select>
                ) : f.kind === 'choice' ? (
                  <Select
                    {...control}
                    value={values[f.key] ?? ''}
                    onChange={(e) => set(f.key, e.target.value)}
                  >
                    {(f.options ?? []).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    {...control}
                    value={values[f.key] ?? ''}
                    maxLength={64}
                    autoComplete="off"
                    onChange={(e) => set(f.key, e.target.value)}
                  />
                )
              }
            </Field>
          ))}
        </div>
      )}
      <div>
        <Button type="button" variant="secondary" onClick={run} disabled={pending}>
          Try it
        </Button>
        {pending ? (
          <span className="sr-only" role="status">
            Trying the route…
          </span>
        ) : null}
      </div>
      {result?.ok === false ? (
        <Alert tone="error" role="alert">
          {result.message}
        </Alert>
      ) : null}
      {result?.ok === true ? (
        <div className={styles.tryRuns}>
          {result.runs.map((r) => {
            const headingId = `try-${workflowKey}-${r.version}`;
            return (
              <section key={r.version} className={styles.tryRun} aria-labelledby={headingId}>
                <h4 id={headingId} className={styles.specHeading}>
                  {r.inUse
                    ? `Version ${r.version} (in use)`
                    : r.version === version
                      ? `Version ${r.version} (draft)`
                      : `Version ${r.version}`}
                </h4>
                {r.plan.blocked ? (
                  <Alert tone="warning" title="This route is blocked.">
                    {r.plan.blockReason ?? ''}
                  </Alert>
                ) : null}
                {(r.plan.warnings ?? []).length > 0 ? (
                  <Alert tone="warning" title="Check before publishing:">
                    <ul>
                      {(r.plan.warnings ?? []).map((w) => (
                        <li key={`${w.stepId}-${w.message}`}>{w.message}</li>
                      ))}
                    </ul>
                  </Alert>
                ) : null}
                {r.plan.steps.length === 0 ? (
                  <p className={styles.hint}>
                    {r.plan.blocked
                      ? 'This workflow produced no approval steps.'
                      : 'No approval is needed for these values.'}
                  </p>
                ) : (
                  <ol className={styles.steps}>
                    {r.plan.steps.map((s) => (
                      <li key={s.seq}>
                        Step {s.seq}: {planStepTarget(s, people, groupNames)}
                        <span className={styles.muted}> - {s.reason}</span>
                        <div className={styles.hint}>
                          Can approve: {approversText(s.eligibleUserIds, people)}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
