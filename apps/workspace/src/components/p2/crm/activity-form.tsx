'use client';

import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import styles from '@/app/(app)/activities/activities.module.css';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import {
  clearDraft,
  loadDraft,
  localDraftKey,
  readDraftSnapshot,
  saveDraft,
} from '@/lib/local-draft';

import { ActivityTypeButtons, type ActivityTypeKind } from './activity-type-buttons';
import { LOG_ACTIVITY_KINDS } from './forms';
import type { FormAction, FormState } from './types';

const EMPTY: Record<string, string> = { subject: '', body: '' };
const DEFAULT_KIND: ActivityTypeKind = 'call';
const noSubscription = () => () => {};
const noDraftOnServer = () => null;
/** The stored field of each text input (lib/local-draft.ts allowlist). */
const DRAFT_FIELD = { subject: 'lead-note.subject', body: 'lead-note.body' } as const;

/**
 * Log a call, meeting, email or note against one record (D39, D40). The type is a row of radio
 * buttons, Call first and selected; nothing here plans a follow-up (no due time), so a logged
 * activity goes straight to History. The record travels as two hidden inputs, so an activity can
 * never carry two subjects (the contract allows exactly one). A saved activity clears the form; a
 * refusal keeps what was typed and the chosen type.
 */
export function ActivityForm({
  action,
  subjectKind,
  subjectId,
  draftOwner,
}: {
  action: FormAction;
  /** `leadId` or `opportunityId`. */
  subjectKind: string;
  subjectId: string;
  /** Keep unsent text on this device for this person (the lead page passes the session's sub). Absent: nothing is kept. */
  draftOwner?: string | undefined;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, {
    values: EMPTY,
    fieldErrors: {},
  });
  const [values, setValues] = useState<Record<string, string | null>>({
    subject: null,
    body: null,
  });
  const subjectKey = draftOwner ? localDraftKey(DRAFT_FIELD.subject, draftOwner, subjectId) : null;
  const bodyKey = draftOwner ? localDraftKey(DRAFT_FIELD.body, draftOwner, subjectId) : null;
  const draftKeys = { subject: subjectKey, body: bodyKey } as const;
  // The server render uses null; after hydration snapshots restore local text without an effect.
  const subjectDraft = useSyncExternalStore(
    noSubscription,
    () => (subjectKey === null ? null : readDraftSnapshot(subjectKey)),
    noDraftOnServer,
  );
  const bodyDraft = useSyncExternalStore(
    noSubscription,
    () => (bodyKey === null ? null : readDraftSnapshot(bodyKey)),
    noDraftOnServer,
  );
  useEffect(() => {
    if (subjectKey) loadDraft(subjectKey);
    if (bodyKey) loadDraft(bodyKey);
  }, [subjectKey, bodyKey]);
  const displayedValues = {
    subject: values['subject'] ?? subjectDraft ?? '',
    body: values['body'] ?? bodyDraft ?? '',
  };

  const [kind, setKind] = useState<ActivityTypeKind>(DEFAULT_KIND);
  const summary = useRef<HTMLDivElement>(null);
  // Made on the first submit (not on render, so server and browser HTML agree). After that the
  // action hands back the key to use: the same one when the outcome is unknown, a new one after a
  // save or a refusal.
  const firstKey = useRef<string | null>(null);
  const submit = (data: FormData) => {
    data.set('idempotencyKey', state.key ?? (firstKey.current ??= crypto.randomUUID()));
    formAction(data);
  };
  const set = (name: string) => (e: { target: { value: string } }) => {
    setValues((v) => ({ ...v, [name]: e.target.value }));
    if (name === 'subject' || name === 'body') {
      const key = draftKeys[name];
      if (key) saveDraft(key, e.target.value);
    }
  };
  const err = state.fieldErrors;

  // A saved activity clears the form (adjusting state while rendering, not in an effect).
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state.ok) {
      setValues(EMPTY);
      setKind(DEFAULT_KIND);
    }
  }
  useEffect(() => {
    if (state.error) summary.current?.focus();
    if (state.ok) toast.success('Activity logged.');
    if (state.ok) {
      if (subjectKey) clearDraft(subjectKey);
      if (bodyKey) clearDraft(bodyKey);
    }
  }, [state, subjectKey, bodyKey]);

  return (
    <form action={submit} noValidate className={styles.activityForm} data-activity-form="ws.crm.activity.form">
      <input type="hidden" name="subjectKind" value={subjectKind} />
      <input type="hidden" name="subjectId" value={subjectId} />

      {state.error ? (
        <Alert ref={summary} tabIndex={-1} tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}

      <ActivityTypeButtons
        kinds={LOG_ACTIVITY_KINDS}
        value={kind}
        onChange={setKind}
        name="kind"
        label="Type"
        {...(err['kind'] ? { error: err['kind'] } : {})}
      />

      <Field label="What it was about" error={err['subject']}>
        {(c) => (
          <Input
            name="subject"
            value={displayedValues.subject}
            onChange={set('subject')}
            maxLength={200}
            required
            {...c}
          />
        )}
      </Field>

      <Field label="Details" optional error={err['body']}>
        {(c) => (
          <Textarea
            name="body"
            rows={3}
            value={displayedValues.body}
            onChange={set('body')}
            maxLength={10000}
            {...c}
          />
        )}
      </Field>

      <div className={styles.formFooter}>
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving' : 'Log activity'}
        </Button>
      </div>
    </form>
  );
}
