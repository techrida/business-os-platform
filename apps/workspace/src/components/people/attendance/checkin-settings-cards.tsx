'use client';

import { useActionState, useRef, useState } from 'react';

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

interface VersionedDraft<T> {
  value: T;
  expectedVersion: number | null;
  revision: number;
}

interface TrackedActionState {
  state: ActionState;
  savedVersion: number | null | undefined;
  okSeq: number;
  submittedRevision: number;
}

/**
 * Pairs a controlled card draft with the setting version it was loaded against so unrelated prop
 * refreshes and failed retries never submit an old draft with a newer version, while a successful
 * save adopts the revalidated value and version for later edits without overwriting newer drafts.
 */
function useVersionedForm<T>(
  value: T,
  version: number | null,
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>,
) {
  const [draft, setDraft] = useState<VersionedDraft<T>>(() => ({
    value,
    expectedVersion: version,
    revision: 0,
  }));
  const [lastSyncedOkSeq, setLastSyncedOkSeq] = useState(0);
  // Keyed by FormData so queued submissions record the draft revision at submit time, not when
  // React drains the useActionState queue after earlier in-flight saves settle.
  const submittedRevisions = useRef(new WeakMap<FormData, number>());

  const [tracked, dispatchAction, pending] = useActionState(
    async (previous: TrackedActionState, formData: FormData): Promise<TrackedActionState> => {
      const rawVersion = formData.get('expectedVersion');
      const submittedVersion =
        typeof rawVersion === 'string' && rawVersion !== '' ? Number(rawVersion) : null;
      const submittedRevision = submittedRevisions.current.get(formData) ?? -1;
      const next = await action(previous.state, formData);
      return next.status === 'ok'
        ? {
            state: next,
            savedVersion: (submittedVersion ?? 0) + 1,
            okSeq: previous.okSeq + 1,
            submittedRevision,
          }
        : {
            state: next,
            savedVersion: previous.savedVersion,
            okSeq: previous.okSeq,
            submittedRevision: previous.submittedRevision,
          };
    },
    { state: IDLE, savedVersion: undefined, okSeq: 0, submittedRevision: 0 },
  );

  if (tracked.okSeq > lastSyncedOkSeq && version === tracked.savedVersion) {
    setLastSyncedOkSeq(tracked.okSeq);
    setDraft((prev) => ({
      value: prev.revision === tracked.submittedRevision ? value : prev.value,
      expectedVersion: version,
      revision: prev.revision,
    }));
  }

  const updateDraft = (updater: (prev: T) => T) => {
    setDraft((prev) => ({
      value: updater(prev.value),
      expectedVersion: prev.expectedVersion,
      revision: prev.revision + 1,
    }));
  };

  const formAction = (formData: FormData) => {
    submittedRevisions.current.set(formData, draft.revision);
    dispatchAction(formData);
  };

  return {
    draftValue: draft.value,
    expectedVersion: draft.expectedVersion,
    updateDraft,
    state: tracked.state,
    formAction,
    pending,
  };
}

export function ConsentTextCard({
  value,
  version,
}: {
  value: string;
  version: number | null;
}): React.JSX.Element {
  const { draftValue, expectedVersion, updateDraft, state, formAction, pending } = useVersionedForm(
    value,
    version,
    saveConsentTextAction,
  );

  return (
    <form action={formAction} noValidate>
      <input type="hidden" name="expectedVersion" value={expectedVersion ?? ''} />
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
            value={draftValue}
            onChange={(event) => {
              const next = event.target.value;
              updateDraft(() => next);
            }}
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
  const { draftValue, expectedVersion, updateDraft, state, formAction, pending } = useVersionedForm(
    value,
    version,
    saveCheckinPolicyAction,
  );

  return (
    <form action={formAction} noValidate>
      <input type="hidden" name="expectedVersion" value={expectedVersion ?? ''} />
      {version === null ? (
        <p>
          <Badge tone="warning">Default, please confirm</Badge>
        </p>
      ) : null}
      <div>
        <label>
          <Checkbox
            name="photoRequired"
            checked={draftValue.photoRequired}
            onCheckedChange={(checked) =>
              updateDraft((prev) => ({ ...prev, photoRequired: checked }))
            }
          />{' '}
          Ask for a photo
        </label>
      </div>
      <div>
        <label>
          <Checkbox
            name="locationRequired"
            checked={draftValue.locationRequired}
            onCheckedChange={(checked) =>
              updateDraft((prev) => ({ ...prev, locationRequired: checked }))
            }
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
