'use client';

import type { AlertSettingsDto } from '@bos/contracts';
import { useActionState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { IDLE } from '../action-state';
import { FormStatus } from '../ui';
import { saveAlertsAction, sendTestAlertAction } from './actions';
import {
  AVATAR_HINT,
  AVATAR_LABEL,
  BOT_NAME_LABEL,
  RULES_LEGEND,
  SAVE_LABEL,
  TEST_FAILED_TITLE,
  TEST_LABEL,
  WEBHOOK_EMPTY_HINT,
  WEBHOOK_LABEL,
  WEBHOOK_REMOVE_LABEL,
  WEBHOOK_STORED,
  botNameShownHint,
} from './copy';
import styles from '../_components/settings.module.css';

/** The alert settings form. The webhook field is never pre-filled: the saved address is write-only. */
export function AlertsForm({ settings }: { settings: AlertSettingsDto }) {
  const [state, formAction, pending] = useActionState(saveAlertsAction, IDLE);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const onList =
    kept.on !== undefined
      ? kept.on.split(',').filter(Boolean)
      : settings.rules.map((r) => r.key).filter((k) => !settings.mutedRules.includes(k));

  return (
    <>
      {/* A new key after a save remounts the form, so its defaults show what the server now holds. */}
      <form
        key={
          settings.botName +
          settings.botAvatarUrl +
          String(settings.webhookSet) +
          settings.mutedRules.join(',')
        }
        noValidate
        action={formAction}
        className={styles.form}
      >
        <Field
          label={WEBHOOK_LABEL}
          hint={settings.webhookSet ? WEBHOOK_STORED : WEBHOOK_EMPTY_HINT}
          error={state.fieldErrors?.webhookUrl}
        >
          {(control) => (
            <Input
              {...control}
              name="webhookUrl"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              defaultValue=""
            />
          )}
        </Field>
        {settings.webhookSet ? (
          <label className={styles.checkLabel}>
            <Checkbox
              name="removeWebhook"
              value="yes"
              defaultChecked={kept.removeWebhook === 'yes'}
            />
            {WEBHOOK_REMOVE_LABEL}
          </label>
        ) : null}
        <Field
          label={BOT_NAME_LABEL}
          hint={botNameShownHint(settings.botNameShown)}
          error={state.fieldErrors?.botName}
        >
          {(control) => (
            <Input
              {...control}
              name="botName"
              autoComplete="off"
              maxLength={80}
              defaultValue={kept.botName ?? settings.botName}
            />
          )}
        </Field>
        <Field label={AVATAR_LABEL} hint={AVATAR_HINT} error={state.fieldErrors?.botAvatarUrl}>
          {(control) => (
            <Input
              {...control}
              name="botAvatarUrl"
              type="url"
              autoComplete="off"
              spellCheck={false}
              maxLength={1000}
              defaultValue={kept.botAvatarUrl ?? settings.botAvatarUrl}
            />
          )}
        </Field>
        <fieldset>
          <legend>{RULES_LEGEND}</legend>
          <div className={styles.checkGrid}>
            {settings.rules.map((rule) => (
              <label key={rule.key} className={styles.checkLabel}>
                <Checkbox name="on" value={rule.key} defaultChecked={onList.includes(rule.key)} />
                {rule.label}
              </label>
            ))}
          </div>
        </fieldset>
        <Button type="submit" disabled={pending}>
          {SAVE_LABEL}
        </Button>
      </form>
      {/* Outside the keyed form: inside, it would remount with the form and announce the same save twice. */}
      <FormStatus state={state} pending={pending} />
    </>
  );
}

/** Sends one test alert and reports Discord's answer in a toast. Sits outside the form, so it never saves. */
export function TestAlertButton() {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="secondary"
      disabled={pending}
      onClick={() => {
        startTransition(async () => {
          try {
            const result = await sendTestAlertAction();
            if (result.status === 'ok') toast.success(result.message);
            else toast.error(TEST_FAILED_TITLE, { description: result.message });
          } catch {
            toast.error(TEST_FAILED_TITLE, { description: 'Check your connection and try again.' });
          }
        });
      }}
    >
      {TEST_LABEL}
    </Button>
  );
}
