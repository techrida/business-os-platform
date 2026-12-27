'use client';

import { useState, type KeyboardEvent } from 'react';
import { DEFAULT_DOCS_ORIGIN, DEFAULT_MCP_ENDPOINT, MCP_SERVER_NAME } from './constants';
import { CopyButton } from './CopyButton';
import styles from './mcp.module.css';

interface ClientTab {
  id: string;
  label: string;
  filename: string;
  copyLabel: string;
  code: string;
}

const CLIENT_TABS: readonly ClientTab[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    filename: 'Terminal',
    copyLabel: 'Copy command',
    code: `claude mcp add --transport http ${MCP_SERVER_NAME} ${DEFAULT_MCP_ENDPOINT}`,
  },
  {
    id: 'cursor',
    label: 'Cursor',
    filename: '.cursor/mcp.json',
    copyLabel: 'Copy JSON',
    code: `{
  "mcpServers": {
    "${MCP_SERVER_NAME}": {
      "url": "${DEFAULT_MCP_ENDPOINT}"
    }
  }
}`,
  },
  {
    id: 'generic',
    label: 'Codex / Antigravity',
    filename: 'Streamable HTTP client',
    copyLabel: 'Copy config',
    code: `URL: ${DEFAULT_MCP_ENDPOINT}
Transport: Streamable HTTP
Auth: OAuth 2.1 auto-discovery (${DEFAULT_DOCS_ORIGIN}/.well-known/oauth-protected-resource)`,
  },
];

export function ClientSetupTabs() {
  const [activeId, setActiveId] = useState<string>(CLIENT_TABS[0]?.id ?? 'claude-code');
  const activeTab = CLIENT_TABS.find((tab) => tab.id === activeId) ?? CLIENT_TABS[0];

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % CLIENT_TABS.length;
    else if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + CLIENT_TABS.length) % CLIENT_TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = CLIENT_TABS.length - 1;
    const nextTab = CLIENT_TABS[nextIndex];
    if (!nextTab) return;
    setActiveId(nextTab.id);
    document.getElementById(`mcp-client-tab-${nextTab.id}`)?.focus();
  }

  if (!activeTab) return null;

  return (
    <div className={styles.tabsCard}>
      <div className={styles.tabList} role="tablist" aria-label="MCP client setup">
        {CLIENT_TABS.map((tab, index) => {
          const selected = tab.id === activeTab.id;
          return (
            <button
              key={tab.id}
              id={`mcp-client-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`mcp-client-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className={`${styles.tab} ${selected ? styles.tabActive : ''}`}
              onClick={() => setActiveId(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div
        id={`mcp-client-panel-${activeTab.id}`}
        role="tabpanel"
        aria-labelledby={`mcp-client-tab-${activeTab.id}`}
        className={styles.tabPanel}
      >
        <div className={styles.snippetHeader}>
          <span className={styles.snippetMeta}>{activeTab.filename}</span>
          <CopyButton
            text={activeTab.code}
            label={activeTab.copyLabel}
            copiedLabel="Copied!"
            compact
          />
        </div>
        <pre className={styles.snippetCode}>
          <code>{activeTab.code}</code>
        </pre>
        {activeTab.id === 'generic' ? (
          <p className={styles.tabsNote}>
            Codex, Antigravity, and any MCP-compatible client can use the same Streamable HTTP URL
            with OAuth 2.1 auto-discovery from{' '}
            <code className={styles.inlineCode}>/.well-known/oauth-protected-resource</code>.
          </p>
        ) : null}
      </div>
    </div>
  );
}
