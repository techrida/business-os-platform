'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { DocApp, TocHeading } from '@/lib/docs-schema';
import type { SearchIndexEntry, SidebarNavData } from '@/lib/docs-store';
import { LeftSidebar } from './LeftSidebar';
import { MobileTocBar } from './MobileTocBar';
import { SearchModal } from './SearchModal';
import { SteppedToc } from './SteppedToc';
import { TopBar } from './TopBar';
import styles from './shell.module.css';

export interface DocsShellProps {
  nav: SidebarNavData;
  searchIndex?: SearchIndexEntry[] | undefined;
  toc?: TocHeading[] | undefined;
  activeSlug?: string | undefined;
  activeApp?: DocApp | undefined;
  appRoute?: string | undefined;
  wideContent?: boolean | undefined;
  children: ReactNode;
}

export function DocsShell({
  nav,
  searchIndex,
  toc = [],
  activeSlug,
  activeApp,
  appRoute,
  wideContent = false,
  children,
}: DocsShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchInstant, setSearchInstant] = useState(false);

  // Global ⌘K / Ctrl+K shortcut toggles instant search modal with zero animation.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchInstant(true);
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Automatically open search modal when landing directly on a URL containing ?q=...
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('q') && params.get('q')?.trim()) {
      setSearchInstant(true);
      setSearchOpen(true);
    }
  }, []);

  const hasToc = toc.length > 0;

  return (
    <div className={styles.shellRoot}>
      <a href="#docs-main-content" className={styles.skipLink}>
        Skip to main content
      </a>
      <TopBar
        activeApp={activeApp}
        activeSlug={activeSlug}
        menuOpen={drawerOpen}
        onOpenMenu={() => setDrawerOpen((prev) => !prev)}
        onOpenSearch={() => {
          setSearchInstant(false);
          setSearchOpen(true);
        }}
      />

      {hasToc && <MobileTocBar headings={toc} />}

      <div className={`${styles.shellGrid} ${!hasToc ? styles.shellGridNoToc : ''}`}>
        <LeftSidebar
          nav={nav}
          activeSlug={activeSlug}
          drawerOpen={drawerOpen}
          onCloseDrawer={() => setDrawerOpen(false)}
        />

        <main className={styles.mainColumn} id="docs-main-content" tabIndex={-1}>
          <div className={wideContent ? styles.articleMeasureWide : styles.articleMeasure}>
            {children}
          </div>
        </main>

        {hasToc && <SteppedToc headings={toc} appRoute={appRoute} />}
      </div>

      <SearchModal
        open={searchOpen}
        onOpenChange={(next) => {
          if (!next) setSearchInstant(false);
          setSearchOpen(next);
        }}
        searchIndex={searchIndex}
        activeApp={activeApp}
        instant={searchInstant}
      />
    </div>
  );
}
