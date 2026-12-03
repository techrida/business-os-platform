'use client';

import {
  InvitePortalCompanyUserBodySchema,
  PortalCompanyUserSchema,
  type PortalCompanyUser,
} from '@bos/contracts';
import { useId, useRef, useState, type FormEvent } from 'react';

import { Alert } from '@/components/portal/alert';
import { Field, Input } from '@/components/portal/field';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';

import { PortalDialog } from '../../projects/_components/portal-dialog';
import styles from './users-admin.module.css';

export type Action =
  { kind: 'invite' } | { kind: 'role' | 'status' | 'cancel'; user: PortalCompanyUser };

const fields = [
  { name: 'givenName', label: 'First name', autoComplete: 'given-name' },
  { name: 'familyName', label: 'Last name', autoComplete: 'family-name' },
  { name: 'email', label: 'Email', autoComplete: 'email' },
] as const;
const roleOptions = [
  { value: 'customer_user', label: 'Customer user' },
  { value: 'customer_admin', label: 'Customer admin' },
];

export function UserDialog({
  action,
  onClose,
  onSaved,
  onCancelled,
}: {
  action: Action;
  onClose: () => void;
  onSaved: (user: PortalCompanyUser, message: string) => void;
  /**
   * A cancelled invitation (the colleague is gone), or the reason it could not be cancelled.
   * `stale` means the server refused because the invitation changed (409, e.g. already accepted).
   */
  onCancelled: (
    result: { ok: true; userId: string } | { ok: false; message: string; stale: boolean },
  ) => void;
}) {
  const formId = useId();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [role, setRole] = useState<string>(
    action.kind === 'role' ? action.user.role : 'customer_user',
  );
  const pending = useRef(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const activating = action.kind === 'status' && action.user.status === 'disabled';
  const toggle = activating ? 'Reactivate' : 'Deactivate';
  const title =
    action.kind === 'invite'
      ? 'Invite user'
      : action.kind === 'role'
        ? 'Change role'
        : action.kind === 'cancel'
          ? 'Cancel invitation?'
          : `${toggle} user`;
  const description =
    action.kind === 'invite'
      ? undefined
      : action.kind === 'role'
        ? `Choose a portal role for ${action.user.displayName}.`
        : action.kind === 'cancel'
          ? `${action.user.displayName || action.user.email} won’t be able to use their invitation link. You can invite them again later.`
          : `${action.user.displayName} will ${activating ? 'regain' : 'lose'} access to your customer portal.`;
  const submitLabel =
    action.kind === 'invite'
      ? 'Send invitation'
      : action.kind === 'role'
        ? 'Save role'
        : action.kind === 'cancel'
          ? 'Cancel invitation'
          : toggle;
  function close() {
    if (!pending.current) onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    setError('');
    if (action.kind === 'cancel') {
      await cancelInvite(action.user.id);
      return;
    }
    let body: string;
    if (action.kind === 'invite') {
      const data = new FormData(event.currentTarget);
      const email = data.get('email');
      const checked = InvitePortalCompanyUserBodySchema.safeParse({
        givenName: data.get('givenName'),
        familyName: data.get('familyName'),
        email: typeof email === 'string' ? email.trim() : '',
        role,
      });
      if (!checked.success) {
        const issues: Record<string, string> = {};
        for (const issue of checked.error.issues) {
          const field = String(issue.path[0]);
          issues[field] =
            field === 'email'
              ? 'Enter a valid email address of up to 254 characters.'
              : field === 'role'
                ? 'Choose a role.'
                : 'Enter a name of 1 to 100 characters.';
        }
        setErrors(issues);
        event.currentTarget
          .querySelector<HTMLElement>(`[name="${Object.keys(issues)[0]}"]`)
          ?.focus();
        return;
      }
      body = JSON.stringify(checked.data);
    } else {
      body = JSON.stringify(
        action.kind === 'role' ? { role } : { status: activating ? 'active' : 'disabled' },
      );
    }
    setErrors({});
    pending.current = true;
    setSaving(true);
    try {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      if (action.kind === 'invite') {
        if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
        headers.set('Idempotency-Key', attempt.current.key);
      }
      const response = await fetch(
        action.kind === 'invite' ? '/api/users' : `/api/users/${action.user.id}`,
        {
          method: action.kind === 'invite' ? 'POST' : 'PATCH',
          headers,
          body,
        },
      );
      const result: unknown = await response.json();
      if (!response.ok) {
        setError(
          result &&
            typeof result === 'object' &&
            'error' in result &&
            typeof result.error === 'string'
            ? result.error
            : 'Could not save this user.',
        );
        return;
      }
      onSaved(
        PortalCompanyUserSchema.parse(result),
        action.kind === 'invite'
          ? 'Invitation sent.'
          : action.kind === 'role'
            ? 'Role updated.'
            : activating
              ? 'User reactivated.'
              : 'User deactivated.',
      );
    } catch {
      setError('Could not confirm the update. Try again.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  async function cancelInvite(userId: string) {
    pending.current = true;
    setSaving(true);
    try {
      const response = await fetch(`/api/users/${userId}/cancel-invite`, { method: 'POST' });
      if (response.ok) {
        onCancelled({ ok: true, userId });
        return;
      }
      const result: unknown = await response.json().catch(() => null);
      onCancelled({
        ok: false,
        stale: response.status === 409,
        message:
          result &&
          typeof result === 'object' &&
          'error' in result &&
          typeof result.error === 'string'
            ? result.error
            : 'Could not cancel the invitation.',
      });
    } catch {
      onCancelled({
        ok: false,
        stale: false,
        message: 'Could not confirm the cancellation. Try again.',
      });
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <PortalDialog
      open
      closeOnOutsideClick={false}
      title={title}
      description={description}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={saving}>
            {action.kind === 'cancel' ? 'Keep invitation' : 'Cancel'}
          </Button>
          <Button
            type="submit"
            form={formId}
            variant={action.kind === 'cancel' ? 'destructive' : 'primary'}
            disabled={saving || (action.kind === 'role' && role === action.user.role)}
          >
            {saving ? (action.kind === 'cancel' ? 'Cancelling…' : 'Saving…') : submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={(event) => void submit(event)} className={styles.form}>
        {action.kind === 'invite' &&
          fields.map(({ name, label, autoComplete }) => (
            <Field key={name} label={label} error={errors[name]}>
              {(control) => (
                <Input
                  {...control}
                  name={name}
                  autoComplete={autoComplete}
                  required
                  disabled={saving}
                  type={name === 'email' ? 'email' : 'text'}
                />
              )}
            </Field>
          ))}
        {action.kind !== 'status' && action.kind !== 'cancel' && (
          <Field label="Role" error={errors.role}>
            {(control) => (
              <Select
                {...control}
                name="role"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                disabled={saving}
                options={roleOptions}
              />
            )}
          </Field>
        )}
        {(action.kind === 'status' || action.kind === 'cancel') && <p>{action.user.email}</p>}
        {error && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
      </form>
    </PortalDialog>
  );
}
