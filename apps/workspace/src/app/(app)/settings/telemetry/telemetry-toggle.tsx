'use client';

import { useState, useTransition } from 'react';

import { Checkbox } from '@/components/ui/checkbox';

export function TelemetryOptInToggle({ initialOptIn }: { initialOptIn: boolean }) {
  const [optIn, setOptIn] = useState(initialOptIn);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function onToggle(next: boolean) {
    setSaved(null);
    setError(null);
    setOptIn(next);
    startTransition(async () => {
      try {
        const res = await fetch('/api/me/telemetry', {
          method: 'PATCH',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ optIn: next }),
        });
        if (!res.ok) {
          setOptIn(!next);
          setError('Could not save your telemetry preference. Please try again.');
          return;
        }
        setSaved(
          next ? 'Telemetry enabled for your account.' : 'Telemetry disabled for your account.',
        );
      } catch {
        setOptIn(!next);
        setError('Network error while saving preference.');
      }
    });
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', maxWidth: '42rem' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem' }}>
        <Checkbox
          id="telemetry-opt-in"
          checked={optIn}
          disabled={isPending}
          onCheckedChange={onToggle}
          data-activity="settings.telemetry.opt_in"
          style={{ marginTop: '0.25rem' }}
        />
        <label htmlFor="telemetry-opt-in" style={{ cursor: isPending ? 'wait' : 'pointer' }}>
          <strong>Opt in to telemetry</strong>
          <span
            style={{
              display: 'block',
              fontSize: '0.9rem',
              opacity: 0.8,
              marginTop: '0.25rem',
            }}
          >
            Help diagnose errors, stale deployments, and workflow issues by recording structured
            activity and non-secret business field values during active testing windows.
          </span>
        </label>
      </div>

      {saved ? (
        <p role="status" style={{ fontSize: '0.875rem', margin: 0 }}>
          {saved}
        </p>
      ) : null}
      {error ? (
        <p role="alert" style={{ fontSize: '0.875rem', margin: 0 }}>
          {error}
        </p>
      ) : null}

      <details style={{ fontSize: '0.875rem', lineHeight: 1.55 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 500 }}>
          Learn more about what data is collected
        </summary>
        <div
          style={{ marginTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}
        >
          <p style={{ margin: 0 }}>
            <strong>What is collected when opted in:</strong> page route codes, button/control
            activations, form submit/validation outcomes, request correlation IDs, latency timings,
            browser/server errors (such as missing Server Actions after a deploy), and non-secret
            business fields such as lead title, company name, quotation amount, and invoice due date.
          </p>
          <p style={{ margin: 0 }}>
            <strong>What is never collected:</strong> passwords, passphrases, API keys, sign-in or
            step-up tokens, cookies, <code>Authorization</code> headers, private keys, or
            secret-shaped strings. All events are automatically scrubbed before queueing and again
            before storage.
          </p>
          <p style={{ margin: 0 }}>
            <strong>Retention:</strong> event metadata is kept for up to 7 days and business field
            values for up to 24 hours in an isolated, access-restricted diagnostics database (
            <code>bos_diag</code>). Access requires Founder permissions plus explicit operator
            enrollment.
          </p>
        </div>
      </details>
    </div>
  );
}
