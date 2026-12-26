import type { Metadata } from 'next';
import Link from 'next/link';
import { CopyButton } from '@/components/mcp/CopyButton';
import { QUICK_SETUP_PROMPT } from '@/components/mcp/constants';
import { KeyIcon } from '@/components/mcp/icons';
import { McpShell } from '@/components/mcp/McpShell';
import { StateCard } from '@/components/mcp/StateCard';
import styles from '@/components/mcp/mcp.module.css';

export const metadata: Metadata = {
  title: 'Connecting to Business OS',
  description: 'Business OS MCP OAuth 2.1 browser sign-in state.',
};

export default function McpConnectPage() {
  return (
    <McpShell centered>
      <StateCard
        tone="brand"
        icon={<KeyIcon />}
        title="Connecting to Business OS..."
        description="OAuth 2.1 authorization with PKCE (Proof Key for Code Exchange: a one-time security check for the sign-in flow) starts from your AI client, opens Business OS sign-in, and returns you to your AI client automatically."
      >
        <div className={styles.stateActions}>
          <a href="/api/mcp/oauth/authorize" className={styles.primaryButton}>
            Start browser sign-in
          </a>
          <Link href="/mcp" className={styles.secondaryButton}>
            Back to MCP setup
          </Link>
        </div>

        <div className={styles.stateSubCard}>
          <p className={styles.stateSubTitle}>Opened this page directly?</p>
          <p className={styles.stateSubText}>
            Normally your AI client initiates the PKCE flow and sends its OAuth parameters to{' '}
            <code>/api/mcp/oauth/authorize</code>. If you opened this page on its own, copy the
            setup prompt into your AI client to start the connection there.
          </p>
          <div className={styles.stateSubActions}>
            <CopyButton
              text={QUICK_SETUP_PROMPT}
              label="Copy setup prompt"
              copiedLabel="Copied!"
              compact
            />
            <a href="/mcp/llms.txt" className={styles.inlineLink} target="_blank" rel="noreferrer">
              View /mcp/llms.txt
            </a>
          </div>
        </div>
      </StateCard>
    </McpShell>
  );
}
