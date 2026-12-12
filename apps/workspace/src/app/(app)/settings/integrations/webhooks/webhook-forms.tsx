'use client';

import { useActionState, useId, useRef, useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { FormStatus } from '../../ui';
import { TokenOnce } from '../_components/token-once';
import area from '../integrations.module.css';
import {
  addWebhookAction,
  deleteWebhookAction,
  pauseWebhookAction,
  replayDeliveryAction,
  resumeWebhookAction,
  sendWebhookTestAction,
} from './actions';
import {
  DELETE_EXPLAINED,
  NO_EVENT_TYPES,
  RESUME_EXPLAINED,
  SECRET_NOTICE,
  WEBHOOK_NAME_MAX,
  WEBHOOK_URL_MAX,
} from './copy';
import type { EventChoice } from './labels';
import { ADD_WEBHOOK_IDLE } from './state';

/** The header button that opens the Add dialog. Every opening mounts a fresh dialog with a new form key. */
export function AddWebhookButton({ eventTypes }: { eventTypes: readonly EventChoice[] }) {
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState('');
  return (
    <>
      <Button
        onClick={() => {
          setFormKey(crypto.randomUUID());
          setOpen(true);
        }}
      >
        Add webhook
      </Button>
      {open ? (
        <AddWebhookDialog
          eventTypes={eventTypes}
          idempotencyKey={formKey}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** Add, then (on success) the signing secret shown once. It stays open until Done, the close button or Escape. */
function AddWebhookDialog({
  eventTypes,
  idempotencyKey,
  onClose,
}: {
  eventTypes: readonly EventChoice[];
  idempotencyKey: string;
  onClose: () => void;
}) {
  const formId = useId();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [ticked, setTicked] = useState<string[]>([]);
  const [state, formAction, pending] = useActionState(addWebhookAction, ADD_WEBHOOK_IDLE);
  const onOpenChange = (next: boolean) => {
    if (!next) onClose();
  };

  if (state.status === 'ok' && state.secret !== undefined) {
    return (
      <Dialog
        open
        onOpenChange={onOpenChange}
        title={`Webhook ${state.webhookName ?? ''} added`}
        size="small"
        closeOnOutsideClick={false}
        footer={<Button onClick={onClose}>Done</Button>}
      >
        <p className={area.tokenNotice}>{SECRET_NOTICE}</p>
        <TokenOnce label="signing secret" value={state.secret} />
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="Add webhook"
      size="small"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            disabled={pending || eventTypes.length === 0}
            aria-busy={pending || undefined}
          >
            Add
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction} className={area.dialogForm}>
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <Field label="Name" hint="For example: Accounting system." error={state.fieldErrors?.name}>
          {(control) => (
            <Input
              name="name"
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              autoComplete="off"
              required
              maxLength={WEBHOOK_NAME_MAX}
              {...control}
            />
          )}
        </Field>
        <Field label="Address" hint="Must start with https://." error={state.fieldErrors?.url}>
          {(control) => (
            <Input
              name="url"
              inputMode="url"
              value={url}
              onChange={(e) => setUrl(e.currentTarget.value)}
              autoComplete="off"
              required
              maxLength={WEBHOOK_URL_MAX}
              {...control}
            />
          )}
        </Field>
        {eventTypes.length === 0 ? (
          <p>{NO_EVENT_TYPES}</p>
        ) : (
          <fieldset className={area.fieldset}>
            <legend className={area.legend}>Events to send</legend>
            <div className={area.checkGrid}>
              {eventTypes.map((choice) => (
                <label
                  key={choice.type}
                  className={area.checkLabel}
                  htmlFor={`${formId}-${choice.type}`}
                >
                  <Checkbox
                    id={`${formId}-${choice.type}`}
                    name="eventTypes"
                    value={choice.type}
                    checked={ticked.includes(choice.type)}
                    onCheckedChange={(on) =>
                      setTicked(
                        on
                          ? [...ticked, choice.type]
                          : ticked.filter((type) => type !== choice.type),
                      )
                    }
                  />
                  <span>
                    {choice.description} <code>{choice.type}</code>
                  </span>
                </label>
              ))}
            </div>
            {state.fieldErrors?.eventTypes ? (
              <p role="alert">{state.fieldErrors.eventTypes}</p>
            ) : null}
          </fieldset>
        )}
        <FormStatus state={state} pending={pending} successToast={false} />
      </form>
    </Dialog>
  );
}

/** Send a signed test to one webhook. A test changes nothing, so it asks first only when it may take 10 s. */
export function SendTestButton({ id, name }: { id: string; name: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="secondary"
      size="small"
      aria-label={`Send test to ${name}`}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() =>
        start(async () => {
          try {
            const result = await sendWebhookTestAction(id);
            if (result.status === 'ok') toast.success(result.message);
            else toast.error('Test delivery', { description: result.message });
          } catch {
            toast.error('Test delivery', { description: 'Check your connection and try again.' });
          }
        })
      }
    >
      Send test
    </Button>
  );
}

/** Pause one active webhook. The version from the row guards against a stale page. */
export function PauseButton({ id, name, version }: { id: string; name: string; version: number }) {
  const [pending, start] = useTransition();
  const key = useRef(crypto.randomUUID());
  return (
    <Button
      variant="secondary"
      size="small"
      aria-label={`Pause ${name}`}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() =>
        start(async () => {
          try {
            const result = await pauseWebhookAction(id, version, key.current);
            if (result.status === 'ok') toast.success(result.message);
            else toast.error('Could not pause the webhook', { description: result.message });
          } catch {
            toast.error('Could not pause the webhook', {
              description: 'Check your connection and try again.',
            });
          }
        })
      }
    >
      Pause
    </Button>
  );
}

/** Resume a paused or switched-off webhook: a test delivery must be answered first. */
export function ResumeButton({ id, name, version }: { id: string; name: string; version: number }) {
  const key = useRef<string | null>(null);
  return (
    <ConfirmDialog
      trigger={
        <Button variant="secondary" size="small" aria-label={`Resume ${name}`}>
          Resume
        </Button>
      }
      title={`Resume ${name}?`}
      description={RESUME_EXPLAINED}
      confirmLabel="Send test and resume"
      onConfirm={async () => {
        key.current ??= crypto.randomUUID();
        try {
          const result = await resumeWebhookAction(id, version, key.current);
          if (result.status === 'ok') {
            toast.success(result.message);
            key.current = null;
            return true;
          }
          toast.error('Could not resume the webhook', { description: result.message });
          key.current = null;
        } catch {
          // The action never answered (a dropped connection, a server restart): say so, and keep the dialog open.
          toast.error('Could not resume the webhook', {
            description: 'Check your connection and try again.',
          });
        }
        return false;
      }}
    />
  );
}

/** Delete one webhook: asks first; deliveries are kept. */
export function DeleteWebhookButton({ id, name }: { id: string; name: string }) {
  const key = useRef<string | null>(null);
  return (
    <ConfirmDialog
      trigger={
        <Button variant="secondary" size="small" aria-label={`Delete ${name}`}>
          Delete
        </Button>
      }
      title={`Delete ${name}?`}
      description={DELETE_EXPLAINED}
      confirmLabel="Delete webhook"
      destructive
      onConfirm={async () => {
        key.current ??= crypto.randomUUID();
        try {
          const result = await deleteWebhookAction(id, key.current);
          if (result.status === 'ok') {
            toast.success(result.message);
            key.current = null;
            return true;
          }
          toast.error('Could not delete the webhook', { description: result.message });
        } catch {
          toast.error('Could not delete the webhook', {
            description: 'Check your connection and try again.',
          });
        }
        return false;
      }}
    />
  );
}

/** Replay one delivered or failed delivery: a new delivery of the same event, with fresh tries. */
export function ReplayButton({
  subscriptionId,
  deliveryId,
  label,
}: {
  subscriptionId: string;
  deliveryId: string;
  label: string;
}) {
  const key = useRef<string | null>(null);
  return (
    <ConfirmDialog
      trigger={
        <Button variant="secondary" size="small" aria-label={`Replay ${label}`}>
          Replay
        </Button>
      }
      title="Send this delivery again?"
      description="A new delivery of the same event is sent, with a fresh set of tries. The audit log records who sent it."
      confirmLabel="Replay delivery"
      onConfirm={async () => {
        key.current ??= crypto.randomUUID();
        try {
          const result = await replayDeliveryAction(subscriptionId, deliveryId, key.current);
          if (result.status === 'ok') {
            toast.success(result.message);
            key.current = null;
            return true;
          }
          toast.error('Could not replay the delivery', { description: result.message });
        } catch {
          toast.error('Could not replay the delivery', {
            description: 'Check your connection and try again.',
          });
        }
        return false;
      }}
    />
  );
}
