import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './mcp.module.css';

export interface McpShellProps {
  children: ReactNode;
  centered?: boolean;
}

export function McpShell({ children, centered = false }: McpShellProps) {
  return (
    <div className={styles.shellRoot}>
      <a href="#mcp-main" className={styles.skipLink}>
        Skip to main content
      </a>
      <header className={styles.topBar}>
        <div className={styles.topBarInner}>
          <Link href="/docs" className={styles.brandLink}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect width="24" height="24" rx="6" fill="#2563eb" />
              <path
                d="M7 7.5H13.5C14.88 7.5 16 8.62 16 10C16 10.95 15.47 11.78 14.69 12.2C15.72 12.56 16.45 13.55 16.45 14.7C16.45 16.16 15.26 17.35 13.8 17.35H7V7.5Z"
                stroke="#ffffff"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <path d="M9.5 12H13.5" stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <span>Business OS</span>
            <span className={styles.brandBadge}>Docs</span>
          </Link>

          <nav className={styles.topNav} aria-label="MCP navigation">
            <Link href="/mcp" className={styles.topNavLinkActive} aria-current="page">
              MCP Setup
            </Link>
            <a href="/mcp/llms.txt" className={styles.topNavLink}>
              llms.txt
            </a>
          </nav>
        </div>
      </header>

      <main id="mcp-main" className={`${styles.main} ${centered ? styles.mainCentered : ''}`}>
        {children}
      </main>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <span>Business OS MCP</span>
          <span aria-hidden="true">·</span>
          <span>Streamable HTTP</span>
          <span aria-hidden="true">·</span>
          <span>OAuth 2.1</span>
          <span aria-hidden="true">·</span>
          <Link href="/docs">Documentation</Link>
        </div>
      </footer>
    </div>
  );
}
