'use client';

import type { AuthenticatorAppSetup } from '@bos/contracts';
import { OTPInput, REGEXP_ONLY_DIGITS } from 'input-otp';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/portal/field';
import { toast } from '@/components/ui/toast';

import { goToFreshSignIn, meRequest, needsFreshSignIn, type MeResult } from './me-client';
import styles from './authenticator-setup.module.css';

const CODE_LENGTH = 6;

export interface AuthenticatorSetupProps {
  /** Replace the current app: the API removes it and registers a new one in the same call. */
  replace: boolean;
  /** The code was accepted. */
  onDone: () => void;
  /** The person stopped, or the start was refused. */
  onCancel: () => void;
}

/**
 * Registers an authenticator app: the QR code to scan (or the secret to type in), then the 6-digit code it shows.
 * The secret lives only in this component's state and is gone when it closes; it never goes into a toast or a log.
 */
export function AuthenticatorSetup({ replace, onDone, onCancel }: AuthenticatorSetupProps) {
  const [setup, setSetup] = useState<AuthenticatorAppSetup | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [verifying, setVerifying] = useState(false);
  // One start per opening, even when React runs the effect twice in development: a second start would replace the
  // secret the person is already scanning.
  const started = useRef<Promise<MeResult<AuthenticatorAppSetup>> | null>(null);
  const handlers = useRef({ onCancel });
  useEffect(() => {
    handlers.current = { onCancel };
  });

  useEffect(() => {
    let live = true;
    started.current ??= meRequest<AuthenticatorAppSetup>('/api/me/security/authenticator-app', {
      method: 'POST',
      body: { replace },
    });
    void started.current.then((result) => {
      if (!live) return;
      if (result.ok) {
        setSetup(result.data);
      } else if (needsFreshSignIn(result)) {
        goToFreshSignIn();
      } else {
        toast.error(result.message);
        handlers.current.onCancel();
      }
    });
    return () => {
      live = false;
    };
  }, [replace]);

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (code.length !== CODE_LENGTH) {
      setError('Enter the 6-digit code from the app.');
      return;
    }
    setError(undefined);
    setVerifying(true);
    const result = await meRequest('/api/me/security/authenticator-app/verify', {
      method: 'POST',
      body: { code },
    });
    setVerifying(false);
    if (result.ok) {
      toast.success('Authenticator app set up');
      onDone();
    } else if (result.code === 'code_wrong') {
      setError(result.message);
      setCode('');
    } else if (needsFreshSignIn(result)) {
      goToFreshSignIn();
    } else {
      toast.error(result.message);
    }
  }

  if (setup === null) {
    return (
      <div className={styles.panel}>
        <p className={styles.waiting} role="status">
          Preparing your authenticator app
        </p>
      </div>
    );
  }

  const grouped = setup.secret.match(/.{1,4}/g)?.join(' ') ?? setup.secret;
  return (
    <form className={styles.panel} onSubmit={(event) => void verify(event)} noValidate>
      {replace ? (
        <p className={styles.notice}>
          Your old authenticator no longer works. Enter a code from the new one to finish.
        </p>
      ) : null}
      <div className={styles.layout}>
        <div className={styles.qr}>
          <QRCodeSVG
            value={setup.uri}
            size={160}
            marginSize={2}
            role="img"
            aria-label="QR code for your authenticator app"
          />
        </div>
        <div className={styles.steps}>
          <div className={styles.step}>
            <p className={styles.stepText}>
              Scan the code with your authenticator app, or type this key into it.
            </p>
            <div className={styles.secretRow}>
              <code className={styles.secret}>{grouped}</code>
              <Button
                variant="secondary"
                size="small"
                aria-label="Copy secret"
                onClick={() => {
                  void navigator.clipboard.writeText(setup.secret).then(
                    () => toast.success('Secret copied'),
                    () =>
                      toast.error('The key could not be copied. Select it and copy it instead.'),
                  );
                }}
              >
                Copy
              </Button>
            </div>
          </div>
          <Field label="6-digit code" error={error} hint="The code the app shows now.">
            {(control) => (
              <OTPInput
                {...control}
                maxLength={CODE_LENGTH}
                pattern={REGEXP_ONLY_DIGITS}
                value={code}
                onChange={(next) => {
                  setCode(next);
                  if (error) setError(undefined);
                }}
                autoComplete="one-time-code"
                noScriptCSSFallback={null}
                containerClassName={styles.otp ?? ''}
                render={({ slots }) => (
                  <div className={styles.slots} data-invalid={error ? 'true' : undefined}>
                    {slots.map((slot, index) => (
                      <div
                        key={index}
                        className={styles.slot}
                        data-active={slot.isActive ? 'true' : undefined}
                      >
                        {slot.char}
                        {slot.hasFakeCaret ? <span className={styles.caret} /> : null}
                      </div>
                    ))}
                  </div>
                )}
              />
            )}
          </Field>
          <div className={styles.actions}>
            <Button
              type="submit"
              size="small"
              disabled={verifying}
              aria-busy={verifying || undefined}
            >
              Verify
            </Button>
            <Button variant="secondary" size="small" disabled={verifying} onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}
