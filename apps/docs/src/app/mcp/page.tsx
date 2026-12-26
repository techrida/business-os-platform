import type { Metadata } from 'next';
import Link from 'next/link';
import { ClientSetupTabs } from '@/components/mcp/ClientSetupTabs';
import { CopyButton } from '@/components/mcp/CopyButton';
import { DEFAULT_MCP_ENDPOINT, QUICK_SETUP_PROMPT } from '@/components/mcp/constants';
import { ExternalLinkIcon, ShieldIcon } from '@/components/mcp/icons';
import { McpShell } from '@/components/mcp/McpShell';
import styles from '@/components/mcp/mcp.module.css';

export const metadata: Metadata = {
  title: 'Connect any AI to Business OS',
  description:
    'Connect Claude, ChatGPT, Cursor, Codex, Antigravity, or any MCP client to Business OS over OAuth 2.1 and Streamable HTTP.',
};

export default function McpSetupPage() {
  return (
    <McpShell>
      <div className={styles.setup}>
        <section className={styles.hero} aria-labelledby="mcp-title">
          <div className={styles.eyebrowRow}>
            <span className={styles.eyebrow}>MCP Server</span>
            <span className={styles.eyebrowDot} aria-hidden="true">
              &middot;
            </span>
            <span className={styles.eyebrowMuted}>Streamable HTTP &middot; OAuth 2.1</span>
          </div>
          <h1 id="mcp-title" className={styles.heroTitle}>
            Connect any AI to Business OS
          </h1>
          <p className={styles.heroLead}>
            Give Claude, ChatGPT, Cursor, Codex, Antigravity, or any Model Context Protocol (MCP)
            client secure access to Business OS. Read and write access is governed by your own
            Business OS role and permissions.
          </p>
          <div className={styles.endpointBar}>
            <span className={styles.endpointLabel}>MCP endpoint</span>
            <code className={styles.endpointValue}>{DEFAULT_MCP_ENDPOINT}</code>
            <CopyButton
              text={DEFAULT_MCP_ENDPOINT}
              label="Copy URL"
              copiedLabel="Copied!"
              compact
            />
          </div>
        </section>

        <section
          id="quick-setup"
          className={styles.quickSetupCard}
          aria-labelledby="quick-setup-title"
        >
          <div className={styles.quickSetupHeader}>
            <div>
              <div className={styles.cardKicker}>Fastest way to connect</div>
              <h2 id="quick-setup-title" className={styles.quickSetupTitle}>
                Quick Setup Prompt
              </h2>
            </div>
            <CopyButton
              text={QUICK_SETUP_PROMPT}
              label="Copy prompt"
              copiedLabel="Copied!"
              variant="primary"
            />
          </div>
          <p className={styles.quickSetupIntro}>
            Paste this into Claude, ChatGPT, Cursor, Codex, Antigravity, or any AI assistant with
            MCP support.
          </p>
          <pre className={styles.promptBlock}>
            <code>{QUICK_SETUP_PROMPT}</code>
          </pre>
          <div className={styles.quickSetupFooter}>
            <span>Works with any AI that can read a URL.</span>
            <a href="/mcp/llms.txt" className={styles.inlineLink} target="_blank" rel="noreferrer">
              View /mcp/llms.txt
              <ExternalLinkIcon />
            </a>
          </div>
        </section>

        <section className={styles.section} aria-labelledby="client-setup-title">
          <div className={styles.sectionHead}>
            <h2 id="client-setup-title" className={styles.sectionTitle}>
              Client setup
            </h2>
            <p className={styles.sectionSub}>
              Prefer manual configuration? Copy the exact setup for your AI client.
            </p>
          </div>
          <ClientSetupTabs />
        </section>

        <section className={styles.section} aria-labelledby="sign-in-title">
          <div className={styles.sectionHead}>
            <h2 id="sign-in-title" className={styles.sectionTitle}>
              How sign-in works
            </h2>
            <p className={styles.sectionSub}>
              OAuth 2.1 with PKCE keeps your password out of your AI client and every action inside
              your Business OS role.
            </p>
          </div>

          <ol className={styles.steps}>
            <li className={styles.stepCard}>
              <span className={styles.stepNumber} aria-hidden="true">
                1
              </span>
              <h3 className={styles.stepTitle}>Paste the prompt or add the endpoint</h3>
              <p className={styles.stepText}>
                Paste the Quick Setup Prompt into your AI client, or add{' '}
                <code>{DEFAULT_MCP_ENDPOINT}</code> as a Streamable HTTP MCP server.
              </p>
            </li>
            <li className={styles.stepCard}>
              <span className={styles.stepNumber} aria-hidden="true">
                2
              </span>
              <h3 className={styles.stepTitle}>Sign in with your Business OS account</h3>
              <p className={styles.stepText}>
                Your browser opens Business OS sign-in at <code>auth.bos.techrida.com</code>. Sign
                in with your normal account and MFA.
              </p>
            </li>
            <li className={styles.stepCard}>
              <span className={styles.stepNumber} aria-hidden="true">
                3
              </span>
              <h3 className={styles.stepTitle}>Return to your AI client</h3>
              <p className={styles.stepText}>
                The browser redirects back automatically. Every read and write runs under your exact
                Business OS role; mutations require explicit <code>confirm: true</code>.
              </p>
            </li>
          </ol>

          <div className={styles.securityNote}>
            <span className={styles.securityIcon}>
              <ShieldIcon />
            </span>
            <p className={styles.securityText}>
              <strong>Role-scoped by default.</strong> Business OS MCP never asks for or stores your
              password. Read and write access follows your Business OS permissions, and write tools
              only run after you confirm them.
            </p>
          </div>
        </section>

        <section className={styles.actionsPanel} aria-labelledby="next-title">
          <div>
            <h2 id="next-title" className={styles.actionsTitle}>
              Ready to test your connection?
            </h2>
            <p className={styles.actionsSub}>
              Start the browser sign-in flow, or review the AI-readable setup instructions.
            </p>
          </div>
          <div className={styles.actions}>
            <Link href="/mcp/connect" className={styles.primaryButton}>
              Test sign-in in browser
            </Link>
            <a
              href="/mcp/llms.txt"
              className={styles.secondaryButton}
              target="_blank"
              rel="noreferrer"
            >
              View /mcp/llms.txt
              <ExternalLinkIcon />
            </a>
          </div>
          <div className={styles.stateLinks}>
            <span className={styles.stateLinksLabel}>Connection states:</span>
            <Link href="/mcp/connect">Connect</Link>
            <Link href="/mcp/connected">Connected</Link>
            <Link href="/mcp/error">Error and retry</Link>
          </div>
        </section>
      </div>
    </McpShell>
  );
}
