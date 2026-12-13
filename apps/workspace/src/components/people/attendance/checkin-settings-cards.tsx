'use client';

import { useActionState, useState } from 'react';

import {
  saveCheckinPolicyAction,
  saveConsentTextAction,
} from '@/app/(app)/settings/people/attendance/actions';
import { IDLE, type ActionState } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Textarea } from '@/components/ui/field';

import admin from './attendance-admin.module.css';

const RETENTION_NOTE =
  'A photo or location is only collected once its retention period is set in Settings > People > Retention.';

export function ConsentTextCard({
  value,
  version,
}: {
  value: string;
  version: number | null;
}): React.JSX.Element {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    saveConsentTextAction,
    IDLE,
  );
  const kept: Record<string, string> = state.status === 'error' ? (state.fields ?? {}) : {};

  return (
    <form action={formAction} noValidate>
      <input type="hidden" name="expectedVersion" value={kept.expectedVersion ?? version ?? ''} />
      <Field
        label="Consent text"
        hint="Shown to each person before their first web check-in. Leave empty to keep web check-in off. A change asks everyone to agree again."
      >
        {(control) => (
          <Textarea
            {...control}
            name="text"
            rows={8}
            maxLength={10000}
            defaultValue={kept.text ?? value}
          />
        )}
      </Field>
      {value === '' ? (
        <p>
          <Badge tone="warning">Web check-in is off</Badge>
        </p>
      ) : null}
      <FormStatus state={state} pending={pending} />
      <Button type="submit">Save</Button>
    </form>
  );
}

export function CheckinPolicyCard({
  value,
  version,
}: {
  value: { photoRequired: boolean; locationRequired: boolean };
  version: number | null;
}): React.JSX.Element {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    saveCheckinPolicyAction,
    IDLE,
  );
  const kept: Record<string, string> = state.status === 'error' ? (state.fields ?? {}) : {};

  const [photoRequired, setPhotoRequired] = useState(
    kept.photoRequired !== undefined ? kept.photoRequired === 'on' : value.photoRequired,
  );
  const [locationRequired, setLocationRequired] = useState(
    kept.locationRequired !== undefined ? kept.locationRequired === 'on' : value.locationRequired,
  );

  return (
    <form action={formAction} noValidate>
      <input type="hidden" name="expectedVersion" value={kept.expectedVersion ?? version ?? ''} />
      {version === null ? (
        <p>
          <Badge tone="warning">Default, please confirm</Badge>
        </p>
      ) : null}
      <div>
        <label>
          <Checkbox
            name="photoRequired"
            checked={photoRequired}
            onCheckedChange={setPhotoRequired}
          />{' '}
          Ask for a photo
        </label>
      </div>
      <div>
        <label>
          <Checkbox
            name="locationRequired"
            checked={locationRequired}
            onCheckedChange={setLocationRequired}
          />{' '}
          Ask for the location
        </label>
      </div>
      <p className={admin.muted}>{RETENTION_NOTE}</p>
      <FormStatus state={state} pending={pending} />
      <Button type="submit">Save</Button>
    </form>
  );
}
