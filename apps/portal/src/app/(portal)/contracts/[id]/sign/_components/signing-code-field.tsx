'use client';

import { useEffect, useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Field, Input } from '@/components/portal/field';
import { Button } from '@/components/ui/button';

import { requestCodeAction } from '../actions';
import styles from '../sign.module.css';

export function SigningCodeField({
  contractId,
  sent,
  onSent,
  code,
  onCode,
  disabled = false,
}: {
  contractId: string;
  sent: { sentTo: string; at: number } | null;
  onSent(value: { sentTo: string; at: number }): void;
  code: string;
  onCode(value: string): void;
  disabled?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (sent === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [sent]);
  const remaining = sent === null ? 0 : Math.max(0, 60_000 - (now - sent.at));

  async function send() {
    setError(null);
    const result = await requestCodeAction(contractId);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSent({ sentTo: result.sentTo, at: Date.now() });
    onCode('');
  }

  return (
    <div className={styles.codeField}>
      {sent === null ? (
        <Button type="button" variant="secondary" disabled={disabled} onClick={() => void send()}>
          Send code
        </Button>
      ) : (
        <>
          <p>Code sent to {sent.sentTo}</p>
          <Field label="Code">
            {(control) => (
              <Input
                {...control}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                pattern="[0-9]{6}"
                value={code}
                onChange={(event) => onCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                disabled={disabled}
              />
            )}
          </Field>
          <Button
            type="button"
            variant="secondary"
            disabled={disabled || remaining > 0}
            onClick={() => void send()}
          >
            {remaining > 0
              ? 'Send a new code in ' + Math.ceil(remaining / 1000) + 's'
              : 'Send a new code'}
          </Button>
        </>
      )}
      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
    </div>
  );
}
