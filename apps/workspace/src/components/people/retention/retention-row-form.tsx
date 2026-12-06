'use client';

import type { RetentionDataClass } from '@bos/contracts';
import { useActionState, useId } from 'react';

import { IDLE } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/form-status';
import { saveRetentionAction } from '@/app/(app)/settings/people/retention/actions';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/field';
import { RETENTION_NOT_SET } from '@/lib/people-retention-text';

/** One data class's retention period with its own Save (one form per class). */
export function RetentionRowForm({
  dataClass,
  label,
  months,
  version,
  lastRun,
}: {
  dataClass: RetentionDataClass;
  label: string;
  months: number | null;
  version: number | null;
  lastRun: string | null;
}) {
  const [state, action, pending] = useActionState(saveRetentionAction, IDLE);
  const headingId = useId();
  return (
    <Card as="section" aria-labelledby={headingId}>
      <h2 id={headingId}>{label}</h2>
      {months === null ? <p>{RETENTION_NOT_SET}</p> : null}
      <form action={action} noValidate>
        <input type="hidden" name="dataClass" value={dataClass} />
        <input
          type="hidden"
          name="expectedVersion"
          value={version === null ? '' : String(version)}
        />
        <Field
          label="Keep for (months)"
          optional
          hint="Months after the record's clock starts. Leave empty to keep everything."
          error={state.status === 'error' && !state.stale ? state.message : undefined}
        >
          {(control) => (
            <Input
              name="months"
              type="number"
              inputMode="numeric"
              min={1}
              max={600}
              step={1}
              defaultValue={state.fields?.months ?? (months === null ? '' : String(months))}
              {...control}
            />
          )}
        </Field>
        <Button type="submit" disabled={pending}>
          Save
        </Button>
        <FormStatus state={state} pending={pending} inline={false} />
      </form>
      {lastRun !== null ? <p>{lastRun}</p> : null}
    </Card>
  );
}
