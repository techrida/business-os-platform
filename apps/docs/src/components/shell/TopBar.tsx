'use client';

import Link from 'next/link';
import type { DocApp } from '@/lib/docs-schema';
import styles from './shell.module.css';

export interface TopBarProps {
  activeApp?: DocApp | undefined;
  activeSlug?: string | undefined;
  onOpenMenu: () => void;
  onOpenSearch: () => void;
  menuOpen: boolean;
}

export function TopBar({ activeApp, activeSlug, onOpenMenu, onOpenSearch, menuOpen }: TopBarProps) {
  const isPortal = activeApp === 'portal-customer' || activeApp === 'portal-vendor';
  const isRoles = Boolean(activeSlug?.includes('quickstart') || activeSlug?.startsWith('roles/'));
  const isWorkspace = !isPortal && !isRoles;

  return (
    <header className={styles.topBar}>
      <div className={styles.topBarInner}>
        <div className={styles.topBarLeft}>
          <button
            type="button"
            className={styles.menuButton}
            onClick={onOpenMenu}
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={menuOpen}
            aria-controls="docs-mobile-drawer"
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M3 5.5H17M3 10H17M3 14.5H17"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
          </button>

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

          <nav className={styles.scopeTabs} aria-label="Documentation scope">
            <Link
              href="/docs"
              className={`${styles.scopeTab} ${isWorkspace ? styles.scopeTabActive : ''}`}
              aria-current={isWorkspace ? 'true' : undefined}
            >
              Workspace
            </Link>
            <Link
              href="/docs#portal-guides"
              className={`${styles.scopeTab} ${isPortal ? styles.scopeTabActive : ''}`}
              aria-current={isPortal ? 'true' : undefined}
            >
              Portal
            </Link>
            <Link
              href="/docs#start-by-role"
              className={`${styles.scopeTab} ${isRoles ? styles.scopeTabActive : ''}`}
              aria-current={isRoles ? 'true' : undefined}
            >
              Roles
            </Link>
          </nav>
        </div>

        <div className={styles.topBarRight}>
          <button
            type="button"
            className={styles.searchTrigger}
            onClick={onOpenSearch}
            aria-label="Search documentation (Command K)"
          >
            <span className={styles.searchTriggerLeft}>
              <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.75" />
                <path
                  d="M13.5 13.5L17 17"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                />
              </svg>
              <span>Search docs…</span>
            </span>
            <kbd className={styles.searchKbd}>⌘K</kbd>
          </button>

          <button
            type="button"
            className={styles.searchIconButton}
            onClick={onOpenSearch}
            aria-label="Search documentation"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.75" />
              <path
                d="M13.5 13.5L17 17"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
          </button>

          <Link href="/docs/edit" className={styles.cmsLink}>
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M11.5 2.5L13.5 4.5L5.5 12.5H3.5V10.5L11.5 2.5Z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </svg>
            <span>CMS Edit</span>
          </Link>
        </div>
      </div>
    </header>
  );
}
