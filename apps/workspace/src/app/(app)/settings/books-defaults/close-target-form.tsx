'use client';

import { useActionState } from 'react';

import type { PeriodFormState } from '@/app/(app)/accounting/periods/_lib/state';
import type { SettingCurrent } from '@/lib/api-admin';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';

import { setCloseTargetDaysAction } from './actions';
import styles from './period-policy-form.module.css';

const PATH = '/settings/books-defaults';

export function CloseTargetForm({ current }: { current: SettingCurrent }) {
  const [state, formAction, pending] = useActionState<PeriodFormState, FormData>(
    setCloseTargetDaysAction,
    { key: '' },
  );
  const value = typeof current.value === 'number' ? current.value : 0;
  return (
    <form action={formAction} noValidate className={styles.form}>
      <input
        type="hidden"
        name="expectedVersion"
        value={current.version === null ? '' : String(current.version)}
      />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {state.error && !pending ? (
        <Alert
          tone="error"
          role="alert"
          actions={state.reload ? <a href={PATH}>Reload this page</a> : null}
        >
          {state.error}
        </Alert>
      ) : null}
      <Field label="Days after the month ends" error={state.errors?.days}>
        {(control) => (
          <Input
            {...control}
            type="number"
            name="days"
            min={0}
            max={60}
            step={1}
            defaultValue={value}
          />
        )}
      </Field>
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
