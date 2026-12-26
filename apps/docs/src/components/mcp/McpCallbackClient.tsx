'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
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
  | { kind: 'redirecting_client'; redirectTo: string }
  | { kind: 'redirecting_browser' };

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

export function McpCallbackClient() {
  const searchParams = useSearchParams();
  const { code, state, error, errorDescription } = readCallbackParams(searchParams);
  const startedRef = useRef(false);
  const [phase, setPhase] = useState<CompletionPhase>({ kind: 'pending' });

  useEffect(() => {
    if (!code || !state || error) return;
    if (startedRef.current) return;
    startedRef.current = true;

    async function completeSignIn() {
      try {
        const response = await fetch('/api/mcp/oauth/complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ code, state }),
          credentials: 'same-origin',
          cache: 'no-store',
        });

        if (!response.ok) {
          window.location.assign('/mcp/error?reason=completion_failed');
          return;
        }

        let payload: unknown = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }

        const parsed = parseCompleteResponse(payload);
        if (!parsed) {
          const rawMode =
            payload && typeof payload === 'object'
              ? (payload as { mode?: unknown }).mode
              : undefined;
          const reason = rawMode === 'client_callback' ? 'invalid_redirect' : 'completion_failed';
          window.location.assign(`/mcp/error?reason=${reason}`);
          return;
        }

        if (parsed.mode === 'client_callback') {
          setPhase({ kind: 'redirecting_client', redirectTo: parsed.redirectTo });
          window.location.assign(parsed.redirectTo);
          return;
        }

        setPhase({ kind: 'redirecting_browser' });
        window.location.assign('/mcp/connected');
      } catch {
        window.location.assign('/mcp/error?reason=network_error');
      }
    }

    void completeSignIn();
  }, [code, state, error]);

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
      description="Exchanging your authorization code with Business OS. Keep this tab open for a moment."
    />
  );
}
