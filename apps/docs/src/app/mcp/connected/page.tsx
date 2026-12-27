import type { Metadata } from 'next';
import Link from 'next/link';
import { CopyButton } from '@/components/mcp/CopyButton';
import { VERIFY_CONNECTION_PROMPT } from '@/components/mcp/constants';
import { ConnectedIcon } from '@/components/mcp/icons';
import { McpShell } from '@/components/mcp/McpShell';
import { StateCard } from '@/components/mcp/StateCard';
import styles from '@/components/mcp/mcp.module.css';

export const metadata: Metadata = {
  title: 'Business OS MCP connected',
  description: 'Business OS MCP authorization succeeded.',
};

export default function McpConnectedPage() {
  return (
    <McpShell centered>
      <StateCard
        tone="success"
        icon={<ConnectedIcon />}
        title="Connected to Business OS"
        description="Business OS MCP authorization succeeded. You can close this tab and return to your AI client. Every tool call now runs under your Business OS role and permissions."
      >
        <div className={styles.verifyCard}>
          <div className={styles.verifyHeader}>
            <span className={styles.verifyLabel}>Verify your connection</span>
            <CopyButton
              text={VERIFY_CONNECTION_PROMPT}
              label="Copy prompt"
              copiedLabel="Copied!"
              compact
            />
          </div>
          <pre className={styles.promptBlock}>
            <code>{VERIFY_CONNECTION_PROMPT}</code>
          </pre>
        </div>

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
            Setup instructions
          </a>
        </div>
      </StateCard>
    </McpShell>
  );
}
