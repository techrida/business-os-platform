'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertIcon, ConnectedIcon, InfoIcon } from './icons';
import {
  getMcpErrorCopy,
  parseCompleteResponse,
  readCallbackParams,
  truncatePlainText,
} from './mcp-state';
import { StateCard } from './StateCard';
import styles from './mcp.module.css';

type CompletionPhase =
  | { kind: 'pending' }
  | { kind: 'consent'; clientName: string; redirectOrigin: string }
  | { kind: 'redirecting_client'; redirectTo: string }
  | { kind: 'redirecting_browser' };

type CompleteOutcome =
  | { kind: 'consent'; clientName: string; redirectOrigin: string }
  | { kind: 'redirect'; redirectTo: string }
  | { kind: 'browser' }
  | { kind: 'error'; reason: string };

function ErrorActions() {
  return (
    <div className={styles.stateActions}>
      <Link href="/mcp" className={styles.primaryButton}>
        Try again
      </Link>
      <a href="/mcp/llms.txt" className={styles.secondaryButton} target="_blank" rel="noreferrer">
        View setup instructions
      </a>
    </div>
  );
}

function interpretComplete(ok: boolean, payload: unknown): CompleteOutcome {
  if (!ok) return { kind: 'error', reason: 'completion_failed' };
  const parsed = parseCompleteResponse(payload);
  if (!parsed) {
    const rawMode =
      payload && typeof payload === 'object' ? (payload as { mode?: unknown }).mode : undefined;
    const reason = rawMode === 'client_callback' ? 'invalid_redirect' : 'completion_failed';
    return { kind: 'error', reason };
  }
  if (parsed.mode === 'consent_required') {
    return {
      kind: 'consent',
      clientName: parsed.consent.clientName,
      redirectOrigin: parsed.consent.redirectOrigin,
    };
  }
  if (parsed.mode === 'client_callback') return { kind: 'redirect', redirectTo: parsed.redirectTo };
  return { kind: 'browser' };
}

async function postComplete(
  code: string,
  state: string,
  approve?: boolean,
): Promise<{ ok: boolean; payload: unknown }> {
  const response = await fetch('/api/mcp/oauth/complete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ code, state, ...(approve === undefined ? {} : { approve }) }),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  return { ok: response.ok, payload };
}

export function McpCallbackClient() {
  const searchParams = useSearchParams();
  const { code, state, error, errorDescription } = readCallbackParams(searchParams);
  const startedRef = useRef(false);
  const [phase, setPhase] = useState<CompletionPhase>({ kind: 'pending' });
  const [busy, setBusy] = useState(false);

  const completeSignIn = useCallback(
    async (approve?: boolean) => {
      if (!code || !state) return;
      if (approve === false) {
        try {
          await postComplete(code, state, false);
        } catch {
          // The browser is leaving for the error page either way.
        }
        window.location.assign('/mcp/error?reason=access_denied');
        return;
      }
      setBusy(true);
      try {
        const result = await postComplete(code, state, approve);
        const outcome = interpretComplete(result.ok, result.payload);
        if (outcome.kind === 'error') {
          window.location.assign(`/mcp/error?reason=${outcome.reason}`);
          return;
        }
        if (outcome.kind === 'consent') {
          setPhase({
            kind: 'consent',
            clientName: outcome.clientName,
            redirectOrigin: outcome.redirectOrigin,
          });
          setBusy(false);
          return;
        }
        if (outcome.kind === 'redirect') {
          setPhase({ kind: 'redirecting_client', redirectTo: outcome.redirectTo });
          window.location.assign(outcome.redirectTo);
          return;
        }
        setPhase({ kind: 'redirecting_browser' });
        window.location.assign('/mcp/connected');
      } catch {
        window.location.assign('/mcp/error?reason=network_error');
      }
    },
    [code, state],
  );

  useEffect(() => {
    if (!code || !state || error) return;
    if (startedRef.current) return;
    startedRef.current = true;
    void completeSignIn();
  }, [code, state, error, completeSignIn]);

  if (error) {
    const copy = getMcpErrorCopy({ reason: error, code: null });
    const detail = truncatePlainText(errorDescription, 280);
    const showDetail = detail !== null && detail.toLowerCase() !== copy.description.toLowerCase();
    return (
      <StateCard
        tone="error"
        icon={<AlertIcon />}
        title={copy.title}
        description={
          <>
            <p className={styles.stateParagraph}>{copy.description}</p>
            {showDetail ? <p className={styles.errorDetail}>{detail}</p> : null}
          </>
        }
      >
        {copy.reference ? (
          <p className={styles.stateReference}>
            Reference: <code>{copy.reference}</code>
          </p>
        ) : null}
        <ErrorActions />
      </StateCard>
    );
  }

  if (code && !state) {
    return (
      <StateCard
        tone="error"
        icon={<AlertIcon />}
        title="Sign-in response was incomplete"
        description="The browser returned without a security state value. Start the connection again from your AI client or the MCP setup page."
      >
        <ErrorActions />
      </StateCard>
    );
  }

  if (!code && !state) {
    return (
      <StateCard
        tone="neutral"
        icon={<InfoIcon />}
        title="No active sign-in session"
        description="This page completes Business OS MCP sign-in when your AI client sends you back with an authorization code. Start from the MCP setup page or your AI client."
      >
        <div className={styles.stateActions}>
          <Link href="/mcp" className={styles.primaryButton}>
            Back to MCP setup
          </Link>
          <a
            href="/mcp/llms.txt"
            className={styles.secondaryButton}
            target="_blank"
            rel="noreferrer"
          >
            View setup instructions
          </a>
        </div>
      </StateCard>
    );
  }

  if (phase.kind === 'consent') {
    return (
      <StateCard
        tone="brand"
        icon={<InfoIcon />}
        title="Allow this app to connect?"
        description={
          <>
            <p className={styles.stateParagraph}>
              <strong>{phase.clientName}</strong> is asking to connect to Business OS as you.
            </p>
            <p className={styles.stateParagraph}>
              After you approve, Business OS will return you to <code>{phase.redirectOrigin}</code>{' '}
              with access to the data and actions your Business OS role allows.
            </p>
            <p className={styles.stateHint}>
              Only approve if you started this connection from that app.
            </p>
          </>
        }
      >
        <div className={styles.stateActions}>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => void completeSignIn(true)}
            disabled={busy}
          >
            {busy ? 'Connecting…' : 'Approve and connect'}
          </button>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => void completeSignIn(false)}
            disabled={busy}
          >
            Cancel
          </button>
        </div>
      </StateCard>
    );
  }

  if (phase.kind === 'redirecting_client') {
    return (
      <StateCard
        tone="success"
        icon={<ConnectedIcon />}
        title="Signed in! Returning to your AI client..."
        description="Business OS sign-in succeeded. Your browser should switch back to your AI client automatically."
      >
        <div className={styles.stateActions}>
          <a href={phase.redirectTo} className={styles.primaryButton}>
            Continue to AI client
          </a>
        </div>
        <p className={styles.stateHint}>
          If your browser blocks the automatic redirect, use the button above.
        </p>
      </StateCard>
    );
  }

  if (phase.kind === 'redirecting_browser') {
    return (
      <StateCard
        tone="success"
        icon={<ConnectedIcon />}
        title="Signed in!"
        description="Opening your connected confirmation..."
      />
    );
  }

  return (
    <StateCard
      tone="brand"
      icon={<span className={styles.spinner} />}
      title="Completing sign-in..."
      description="Checking your Business OS authorization response. Keep this tab open for a moment."
    />
  );
}
