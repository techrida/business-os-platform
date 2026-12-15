'use client';

import type { AddKeyKind, AddKeyLink, MySecurity, NamedCredential } from '@bos/contracts';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';

import { Alert } from '@/components/portal/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/portal/field';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';

import { AuthenticatorSetup } from './authenticator-setup';
import { goToFreshSignIn, meRequest, needsFreshSignIn, type MeResult } from './me-client';
import { ProfileSessions } from './profile-sessions';
import styles from './profile-dialog.module.css';

const SECOND_STEP_REQUIRED =
  'Your organisation requires a second step. Add another before removing this one.';
const ONLY_SIGN_IN =
  'This is your only way to sign in. Set a password or add another passkey first.';
const REPLACE_WARNING =
  "Your current authenticator stops working now. If you close this before entering a code, you'll set up a new one at your next sign-in.";

/**
 * The person's sign-in methods: password, authenticator app, passkeys and security keys. Read when the dialog opens
 * and again whenever the window regains focus, because passkeys and security keys are added on the sign-in pages in
 * another tab. The API is the authority on every removal and says in advance which ones it would refuse
 * (`removable`, `authenticatorAppRemovable`); the blocked states here only show that and explain why.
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
   * One removal: a fresh sign-in when the API asks for one, otherwise a toast. A success updates the list here at once,
   * then reads it again for the `removable` flags of what is left; the API's read includes its own recent changes, so
   * ZITADEL's lag does not bring the removed one back. A refusal reads it again too.
   */
  const remove = useCallback(
    async (path: string, done: string, removed: (data: MySecurity) => MySecurity) => {
      const result = await meRequest(path, { method: 'DELETE' });
      if (needsFreshSignIn(result)) {
        goToFreshSignIn();
      } else if (result.ok) {
        toast.success(done);
        setData((current) => (current === null ? current : removed(current)));
        reload();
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
        reload={reload}
        setup={setup}
        onSetup={setSetup}
        onSetupDone={() => {
          setSetup(null);
          setData((current) =>
            current === null ? current : { ...current, authenticatorApp: true },
          );
          // A new app can free a key that was the last second step: read the flags again.
          reload();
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
      <ProfileSessions />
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
  reload,
  setup,
  onSetup,
  onSetupDone,
  onSetupCancelled,
}: {
  data: MySecurity;
  remove: Remove;
  reload: () => void;
  setup: { replace: boolean } | null;
  onSetup: (setup: { replace: boolean }) => void;
  onSetupDone: () => void;
  onSetupCancelled: () => void;
}) {
  const { policy } = data;

  return (
    <div className={styles.methods}>
      <PasswordMethod hasPassword={data.hasPassword} onNoPassword={reload} />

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
                    blockedReason={data.authenticatorAppRemovable ? null : SECOND_STEP_REQUIRED}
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

      {policy.passkeysAllowed || data.passkeys.length > 0 ? (
        <CredentialList
          title="Passkeys"
          noun="passkey"
          items={data.passkeys}
          addKind={policy.passkeysAllowed ? 'passkey' : null}
          blockedReason={ONLY_SIGN_IN}
          onRemove={(item) =>
            remove(
              `/api/me/security/passkeys/${encodeURIComponent(item.id)}`,
              'Passkey removed',
              (d) => ({ ...d, passkeys: d.passkeys.filter((p) => p.id !== item.id) }),
            )
          }
        />
      ) : null}

      {policy.securityKeysAllowed || data.securityKeys.length > 0 ? (
        <CredentialList
          title="Security keys"
          noun="security key"
          items={data.securityKeys}
          addKind={policy.securityKeysAllowed ? 'security_key' : null}
          blockedReason={SECOND_STEP_REQUIRED}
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
  addKind,
  blockedReason,
  onRemove,
}: {
  title: string;
  noun: string;
  items: readonly NamedCredential[];
  /** The kind Add registers, or null when the organisation does not allow adding one. */
  addKind: AddKeyKind | null;
  /** Why the API refuses an item it marks not `removable`: a passkey is a way in, a key a second step. */
  blockedReason: string;
  onRemove: (item: NamedCredential) => Promise<void>;
}) {
  return (
    <Method
      title={title}
      status={items.length === 0 ? 'None yet' : `${items.length} added`}
      actions={addKind ? <AddKeyButton kind={addKind} noun={noun} /> : null}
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
                  blockedReason={item.removable ? null : blockedReason}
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

const TAB_BLOCKED = 'Your browser blocked the new tab. Allow pop-ups for this site and try again.';

/**
 * Add a passkey or security key on the sign-in host's own page, in a new tab: a key is bound to the host it was made
 * on. The page's address needs a recent sign-in, so it comes from the API after the click; the tab is opened blank
 * inside the click (a tab opened after an await is a popup the browser blocks), then pointed at the page, or closed
 * if the API refuses. The list reads itself again when this window gets focus back.
 */
function AddKeyButton({ kind, noun }: { kind: AddKeyKind; noun: string }) {
  const [busy, setBusy] = useState(false);

  async function add() {
    const tab = window.open('', '_blank');
    if (tab === null) {
      toast.error(TAB_BLOCKED);
      return;
    }
    // Opened without `noopener` so the address can be set below; cut the link back to this page by hand.
    tab.opener = null;
    setBusy(true);
    const result = await meRequest<AddKeyLink>(`/api/me/security/add-key/${kind}`, {
      method: 'POST',
    });
    setBusy(false);
    if (result.ok) {
      tab.location.href = result.data.url;
      return;
    }
    tab.close();
    if (needsFreshSignIn(result)) goToFreshSignIn();
    else toast.error(result.message);
  }

  return (
    <Button
      variant="secondary"
      size="small"
      disabled={busy}
      aria-busy={busy || undefined}
      onClick={() => void add()}
    >
      Add {noun}
      <span className="sr-only"> (opens in a new tab)</span>
    </Button>
  );
}

/** `onNoPassword`: the API says there is no password after all; reading the list again shows Set a password. */
function PasswordMethod({
  hasPassword,
  onNoPassword,
}: {
  hasPassword: boolean;
  onNoPassword: () => void;
}) {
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
      {changing ? (
        <PasswordForm
          onDone={() => setChanging(false)}
          onNoPassword={() => {
            setChanging(false);
            onNoPassword();
          }}
        />
      ) : null}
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
function PasswordForm({ onDone, onNoPassword }: { onDone: () => void; onNoPassword: () => void }) {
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
    // A field the server refused gets the message on its own line as well as the toast.
    if (result.code === 'current_password_wrong') setErrors({ current: result.message });
    else if (result.code === 'password_policy') setErrors({ next: result.message });
    toast.error(result.message);
    if (result.code === 'no_password') onNoPassword();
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
