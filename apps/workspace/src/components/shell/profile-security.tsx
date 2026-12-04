'use client';

import type { MySecurity, NamedCredential } from '@bos/contracts';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';

import { AuthenticatorSetup } from './authenticator-setup';
import { goToFreshSignIn, meRequest, needsFreshSignIn, type MeResult } from './me-client';
import styles from './profile-dialog.module.css';

const SECOND_STEP_REQUIRED =
  'Your organisation requires a second step. Add another before removing this one.';
const ONLY_SIGN_IN = 'This is your only way to sign in. Set a password before removing it.';
const REPLACE_WARNING =
  "Your current authenticator stops working now. If you close this before entering a code, you'll set up a new one at your next sign-in.";

/**
 * The person's sign-in methods: password, authenticator app, passkeys and security keys. Read when the dialog opens
 * and again whenever the window regains focus, because passkeys and security keys are added on the sign-in pages in
 * another tab. The API is the authority on every removal; the blocked states here only explain in advance what it
 * would refuse.
 */
export function ProfileSecurity() {
  const [data, setData] = useState<MySecurity | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** An authenticator setup in progress; kept here so a refresh on focus does not close it. */
  const [setup, setSetup] = useState<{ replace: boolean } | null>(null);

  const apply = useCallback((result: MeResult<MySecurity>) => {
    if (result.ok) {
      setData(result.data);
      setLoadError(null);
    } else {
      setLoadError(result.message);
    }
  }, []);
  const reload = useCallback(() => {
    void meRequest<MySecurity>('/api/me/security').then(apply);
  }, [apply]);

  useEffect(() => {
    let live = true;
    const read = () => {
      void meRequest<MySecurity>('/api/me/security').then((result) => {
        if (live) apply(result);
      });
    };
    read();
    window.addEventListener('focus', read);
    return () => {
      live = false;
      window.removeEventListener('focus', read);
    };
  }, [apply]);

  /**
   * One removal: a fresh sign-in when the API asks for one, otherwise a toast. ZITADEL's lists lag a few seconds
   * after a write, so a success updates the list here instead of reading it again; a refusal reads it again.
   */
  const remove = useCallback(
    async (path: string, done: string, removed: (data: MySecurity) => MySecurity) => {
      const result = await meRequest(path, { method: 'DELETE' });
      if (needsFreshSignIn(result)) {
        goToFreshSignIn();
      } else if (result.ok) {
        toast.success(done);
        setData((current) => (current === null ? current : removed(current)));
      } else {
        toast.error(result.message);
        reload();
      }
    },
    [reload],
  );

  let content: ReactNode;
  if (data !== null) {
    content = (
      <Methods
        data={data}
        remove={remove}
        setup={setup}
        onSetup={setSetup}
        onSetupDone={() => {
          setSetup(null);
          setData((current) =>
            current === null ? current : { ...current, authenticatorApp: true },
          );
        }}
        onSetupCancelled={() => {
          setSetup(null);
          reload();
        }}
      />
    );
  } else if (loadError !== null) {
    content = (
      <Alert
        tone="error"
        role="alert"
        title="Your sign-in methods could not be loaded."
        actions={
          <Button variant="secondary" size="small" onClick={reload}>
            Try again
          </Button>
        }
      >
        {loadError}
      </Alert>
    );
  } else {
    content = (
      <p className={styles.loading} role="status">
        Loading your sign-in methods
      </p>
    );
  }

  return (
    <section className={styles.security} aria-labelledby="profile-security-title">
      <h3 id="profile-security-title" className={styles.sectionTitle}>
        Sign-in and security
      </h3>
      {content}
    </section>
  );
}

type Remove = (
  path: string,
  done: string,
  removed: (data: MySecurity) => MySecurity,
) => Promise<void>;

function Methods({
  data,
  remove,
  setup,
  onSetup,
  onSetupDone,
  onSetupCancelled,
}: {
  data: MySecurity;
  remove: Remove;
  setup: { replace: boolean } | null;
  onSetup: (setup: { replace: boolean }) => void;
  onSetupDone: () => void;
  onSetupCancelled: () => void;
}) {
  const { policy } = data;
  const appBlocked = policy.forceMfa && data.securityKeys.length === 0;
  const lastKeyBlocked =
    policy.forceMfa && data.securityKeys.length === 1 && !data.authenticatorApp;
  const lastPasskeyBlocked = data.passkeys.length === 1 && !data.hasPassword;

  return (
    <div className={styles.methods}>
      <PasswordMethod hasPassword={data.hasPassword} />

      {policy.authenticatorAppAllowed || data.authenticatorApp ? (
        <Method
          title="Authenticator app"
          status={data.authenticatorApp ? 'On' : 'Not set up'}
          actions={
            setup !== null ? null : (
              <>
                {policy.authenticatorAppAllowed && !data.authenticatorApp ? (
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={() => onSetup({ replace: false })}
                  >
                    Set up
                  </Button>
                ) : null}
                {policy.authenticatorAppAllowed && data.authenticatorApp ? (
                  <ConfirmDialog
                    trigger={
                      <Button variant="secondary" size="small">
                        Replace
                      </Button>
                    }
                    title="Replace your authenticator app?"
                    description={REPLACE_WARNING}
                    confirmLabel="Replace app"
                    destructive
                    onConfirm={() => onSetup({ replace: true })}
                  />
                ) : null}
                {data.authenticatorApp ? (
                  <RemoveAction
                    label="Remove authenticator app"
                    title="Remove your authenticator app?"
                    description="You will no longer be asked for a code from it when you sign in."
                    confirmLabel="Remove app"
                    blockedReason={appBlocked ? SECOND_STEP_REQUIRED : null}
                    onConfirm={() =>
                      remove(
                        '/api/me/security/authenticator-app',
                        'Authenticator app removed',
                        (d) => ({
                          ...d,
                          authenticatorApp: false,
                        }),
                      )
                    }
                  />
                ) : null}
              </>
            )
          }
        >
          {setup !== null ? (
            <AuthenticatorSetup
              replace={setup.replace}
              onDone={onSetupDone}
              onCancel={onSetupCancelled}
            />
          ) : null}
        </Method>
      ) : null}

      {policy.passkeysAllowed || data.passkeys.length > 0 || data.addPasskeyUrl ? (
        <CredentialList
          title="Passkeys"
          noun="passkey"
          items={data.passkeys}
          addUrl={data.addPasskeyUrl}
          blockedReason={lastPasskeyBlocked ? ONLY_SIGN_IN : null}
          onRemove={(item) =>
            remove(
              `/api/me/security/passkeys/${encodeURIComponent(item.id)}`,
              'Passkey removed',
              (d) => ({ ...d, passkeys: d.passkeys.filter((p) => p.id !== item.id) }),
            )
          }
        />
      ) : null}

      {policy.securityKeysAllowed || data.securityKeys.length > 0 || data.addSecurityKeyUrl ? (
        <CredentialList
          title="Security keys"
          noun="security key"
          items={data.securityKeys}
          addUrl={data.addSecurityKeyUrl}
          blockedReason={lastKeyBlocked ? SECOND_STEP_REQUIRED : null}
          onRemove={(item) =>
            remove(
              `/api/me/security/security-keys/${encodeURIComponent(item.id)}`,
              'Security key removed',
              (d) => ({ ...d, securityKeys: d.securityKeys.filter((k) => k.id !== item.id) }),
            )
          }
        />
      ) : null}
    </div>
  );
}

/** One method: its name and state on the left, its actions on the right, anything more underneath. */
function Method({
  title,
  status,
  actions,
  children,
}: {
  title: string;
  status: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={styles.method}>
      <div className={styles.methodHead}>
        <div className={styles.methodText}>
          <h4 className={styles.methodTitle}>{title}</h4>
          <p className={styles.methodStatus}>{status}</p>
        </div>
        {actions ? <div className={styles.methodActions}>{actions}</div> : null}
      </div>
      {children}
    </div>
  );
}

/**
 * Remove with a confirmation. When the API would refuse, the button stays in its place and focusable, marked
 * `aria-disabled`, and its tooltip says why (a native `disabled` button could never show the reason).
 */
function RemoveAction({
  label,
  title,
  description,
  confirmLabel,
  blockedReason,
  onConfirm,
}: {
  label: string;
  title: string;
  description: string;
  confirmLabel: string;
  blockedReason: string | null;
  onConfirm: () => Promise<void>;
}) {
  if (blockedReason !== null) {
    return (
      <Tooltip content={blockedReason}>
        <Button
          variant="ghost"
          size="small"
          aria-label={label}
          aria-disabled="true"
          className={styles.blocked}
          onClick={(event) => event.preventDefault()}
        >
          Remove
        </Button>
      </Tooltip>
    );
  }
  return (
    <ConfirmDialog
      trigger={
        <Button variant="ghost" size="small" aria-label={label}>
          Remove
        </Button>
      }
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      destructive
      onConfirm={onConfirm}
    />
  );
}

function CredentialList({
  title,
  noun,
  items,
  addUrl,
  blockedReason,
  onRemove,
}: {
  title: string;
  noun: string;
  items: readonly NamedCredential[];
  addUrl: string | null;
  blockedReason: string | null;
  onRemove: (item: NamedCredential) => Promise<void>;
}) {
  return (
    <Method
      title={title}
      status={items.length === 0 ? 'None yet' : `${items.length} added`}
      actions={
        addUrl ? (
          <LinkButton
            variant="secondary"
            size="small"
            href={addUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Add {noun}
            <span className="sr-only"> (opens in a new tab)</span>
          </LinkButton>
        ) : null
      }
    >
      {items.length > 0 ? (
        <ul className={styles.list} aria-label={title}>
          {items.map((item) => {
            // Names come from the browser (" Linux, Chrome Headless") and cannot be renamed, so tidy them here.
            const shown = item.name.trim() || `Unnamed ${noun}`;
            return (
              <li key={item.id} className={styles.listItem}>
                <span className={styles.itemName}>{shown}</span>
                <RemoveAction
                  label={`Remove ${noun} ${shown}`}
                  title={`Remove ${noun} “${shown}”?`}
                  description={`You can no longer sign in with this ${noun}.`}
                  confirmLabel={`Remove ${noun}`}
                  blockedReason={blockedReason}
                  onConfirm={() => onRemove(item)}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
    </Method>
  );
}

function PasswordMethod({ hasPassword }: { hasPassword: boolean }) {
  const [changing, setChanging] = useState(false);
  const [sending, setSending] = useState(false);

  if (!hasPassword) {
    return (
      <Method
        title="Password"
        status="No password yet. A link to set one goes to your email."
        actions={
          <Button
            variant="secondary"
            size="small"
            disabled={sending}
            aria-busy={sending || undefined}
            onClick={() => {
              setSending(true);
              void meRequest('/api/me/security/password-link', { method: 'POST' }).then(
                (result) => {
                  setSending(false);
                  if (result.ok) toast.success('We emailed you a link to set your password.');
                  else toast.error(result.message);
                },
              );
            }}
          >
            Set a password
          </Button>
        }
      />
    );
  }

  return (
    <Method
      title="Password"
      status="Set"
      actions={
        changing ? null : (
          <Button variant="secondary" size="small" onClick={() => setChanging(true)}>
            Change password
          </Button>
        )
      }
    >
      {changing ? <PasswordForm onDone={() => setChanging(false)} /> : null}
    </Method>
  );
}

type PasswordErrors = {
  current?: string | undefined;
  next?: string | undefined;
  confirm?: string | undefined;
};

/** The contract's limit on either password. */
const PASSWORD_MAX = 200;
const tooLong = (value: string): string | undefined =>
  value.length > PASSWORD_MAX ? `Use at most ${PASSWORD_MAX} characters.` : undefined;

/** Current, new and confirm. The values live only while the form is open. */
function PasswordForm({ onDone }: { onDone: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<PasswordErrors>({});
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const found: PasswordErrors = {
      current: current === '' ? 'Enter your current password.' : tooLong(current),
      next: next === '' ? 'Enter a new password.' : tooLong(next),
      confirm: next !== confirm ? 'The passwords do not match.' : undefined,
    };
    setErrors(found);
    if (found.current || found.next || found.confirm) return;
    setSaving(true);
    const result = await meRequest('/api/me/security/password', {
      method: 'POST',
      body: { currentPassword: current, newPassword: next },
    });
    setSaving(false);
    if (result.ok) {
      toast.success('Password changed');
      onDone();
      return;
    }
    if (result.code === 'current_password_wrong') setErrors({ current: result.message });
    else if (result.code === 'password_policy') setErrors({ next: result.message });
    else toast.error(result.message);
  }

  return (
    <form className={styles.inlineForm} onSubmit={(event) => void save(event)} noValidate>
      <Field label="Current password" error={errors.current}>
        {(control) => (
          <Input
            {...control}
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.currentTarget.value)}
          />
        )}
      </Field>
      <Field label="New password" error={errors.next}>
        {(control) => (
          <Input
            {...control}
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.currentTarget.value)}
          />
        )}
      </Field>
      <Field label="Confirm new password" error={errors.confirm}>
        {(control) => (
          <Input
            {...control}
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.currentTarget.value)}
          />
        )}
      </Field>
      <div className={styles.inlineActions}>
        <Button type="submit" size="small" disabled={saving} aria-busy={saving || undefined}>
          Save password
        </Button>
        <Button variant="secondary" size="small" disabled={saving} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
