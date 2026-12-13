'use client';

import type { LateDatePolicy, PeriodPolicyDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import type { PeriodFormState } from '@/app/(app)/accounting/periods/_lib/state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Radio, RadioGroup } from '@/components/ui/checkbox';

import { setPeriodPolicyAction } from './actions';
import styles from './period-policy-form.module.css';

const PATH = '/settings/books-defaults';

const OPTIONS: readonly { value: LateDatePolicy; label: string }[] = [
  {
    value: 'first_open_period',
    label: 'Move it to the first day of the earliest open month',
  },
  {
    value: 'refuse',
    label: 'Refuse it, and ask for a date in an open month',
  },
];

export interface PeriodPolicyFormProps {
  policy: PeriodPolicyDto;
}

export function PeriodPolicyForm({ policy }: PeriodPolicyFormProps) {
  const [choice, setChoice] = useState<LateDatePolicy>(policy.lateDatePolicy);
  const [seenPolicy, setSeenPolicy] = useState(policy.lateDatePolicy);
  if (seenPolicy !== policy.lateDatePolicy) {
    setSeenPolicy(policy.lateDatePolicy);
    setChoice(policy.lateDatePolicy);
  }

  const [state, formAction, pending] = useActionState<PeriodFormState, FormData>(
    setPeriodPolicyAction,
    { key: '' },
  );

  return (
    <form action={formAction} noValidate className={styles.form}>
      <input type="hidden" name="expectedVersion" value={policy.version} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>When a document is dated in a closed month</legend>
        <RadioGroup
          name="lateDatePolicy"
          value={choice}
          onValueChange={(next) => setChoice(next as LateDatePolicy)}
          className={styles.options}
        >
          {OPTIONS.map((option) => (
            <label key={option.value} className={styles.option}>
              <Radio value={option.value} />
              <span>{option.label}</span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>
      {state.error && !pending ? (
        <Alert
          tone="error"
          role="alert"
          actions={state.reload ? <a href={PATH}>Reload this page</a> : null}
        >
          {state.error}
        </Alert>
      ) : null}
      <div className={styles.foot}>
        <Button type="submit" disabled={pending}>
          Save
        </Button>
        {state.done && !pending ? (
          <p className={styles.saved} role="status">
            Saved
          </p>
        ) : null}
      </div>
    </form>
  );
}
