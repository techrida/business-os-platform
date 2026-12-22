'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SidebarNavData, SidebarNavGroup } from '@/lib/docs-store';
import styles from './shell.module.css';

export interface LeftSidebarProps {
  nav: SidebarNavData;
  activeSlug?: string | undefined;
  drawerOpen: boolean;
  onCloseDrawer: () => void;
}

function getAllGroups(nav: SidebarNavData): SidebarNavGroup[] {
  return [...nav.workspace, ...nav.quickstarts, ...nav.portalCustomer, ...nav.portalVendor];
}

function NavGroupBlock({
  group,
  isOpen,
  activeSlug,
  onToggle,
  onNavigate,
}: {
  group: SidebarNavGroup;
  isOpen: boolean;
  activeSlug?: string | undefined;
  onToggle: (id: string) => void;
  onNavigate?: (() => void) | undefined;
}) {
  const listId = `nav-group-${group.id}`;

  return (
    <div className={styles.navGroup}>
      <button
        type="button"
        className={styles.navGroupToggle}
        aria-expanded={isOpen}
        aria-controls={listId}
        onClick={() => onToggle(group.id)}
      >
        <span>{group.label}</span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className={`${styles.navChevron} ${isOpen ? styles.navChevronOpen : ''}`}
        >
          <path
            d="M6 4L10 8L6 12"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {isOpen && (
        <ul id={listId} className={styles.navList}>
          {group.items.map((item) => {
            const isActive = activeSlug === item.slug;
            return (
              <li key={item.slug}>
                <Link
                  href={item.href}
                  title={item.title}
                  className={`${styles.navLink} ${isActive ? styles.navLinkActive : ''}`}
                  aria-current={isActive ? 'page' : undefined}
                  {...(onNavigate ? { onClick: onNavigate } : {})}
                >
                  <span className={styles.navLinkText}>{item.title}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function SidebarContent({
  nav,
  activeSlug,
  openMap,
  onToggle,
  onNavigate,
}: {
  nav: SidebarNavData;
  activeSlug?: string | undefined;
  openMap: Record<string, boolean>;
  onToggle: (id: string) => void;
  onNavigate?: (() => void) | undefined;
}) {
  const hasPortal = nav.portalCustomer.length > 0 || nav.portalVendor.length > 0;
  const hasAny = nav.workspace.length > 0 || nav.quickstarts.length > 0 || hasPortal;

  if (!hasAny) {
    return (
      <p className={styles.navEmpty}>
        No published docs yet. Add articles via <Link href="/docs/edit">CMS Edit</Link>.
      </p>
    );
  }

  return (
    <nav aria-label="Documentation navigation">
      {nav.workspace.length > 0 && (
        <div className={styles.navSection}>
          <div className={styles.navSectionEyebrow}>Workspace</div>
          {nav.workspace.map((group) => (
            <NavGroupBlock
              key={group.id}
              group={group}
              isOpen={openMap[group.id] ?? true}
              activeSlug={activeSlug}
              onToggle={onToggle}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}

      {nav.quickstarts.length > 0 && (
        <div
          className={`${styles.navSection} ${nav.workspace.length > 0 ? styles.navSectionDivider : ''}`}
        >
          <div className={styles.navSectionEyebrow}>Role Guides</div>
          {nav.quickstarts.map((group) => (
            <NavGroupBlock
              key={group.id}
              group={group}
              isOpen={openMap[group.id] ?? true}
              activeSlug={activeSlug}
              onToggle={onToggle}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}

      {hasPortal && (
        <div className={styles.portalFrame}>
          <div className={styles.navSectionEyebrow}>External Portals</div>
          {nav.portalCustomer.map((group) => (
            <NavGroupBlock
              key={group.id}
              group={group}
              isOpen={openMap[group.id] ?? true}
              activeSlug={activeSlug}
              onToggle={onToggle}
              onNavigate={onNavigate}
            />
          ))}
          {nav.portalVendor.map((group) => (
            <NavGroupBlock
              key={group.id}
              group={group}
              isOpen={openMap[group.id] ?? true}
              activeSlug={activeSlug}
              onToggle={onToggle}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}
    </nav>
  );
}

export function LeftSidebar({ nav, activeSlug, drawerOpen, onCloseDrawer }: LeftSidebarProps) {
  const allGroups = useMemo(() => getAllGroups(nav), [nav]);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const group of allGroups) {
      initial[group.id] = true;
    }
    return initial;
  });

  const drawerRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const navigatingRef = useRef(false);

  // Keep drawer mounted during the 200ms exit transition for smooth interruptible motion.
  const [mounted, setMounted] = useState(drawerOpen);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (drawerOpen) {
      navigatingRef.current = false;
      setMounted(true);
      const raf = window.requestAnimationFrame(() => {
        setVisible(true);
      });
      return () => window.cancelAnimationFrame(raf);
    }

    setVisible(false);
    const closeTimer = window.setTimeout(() => {
      setMounted(false);
    }, 220);
    return () => window.clearTimeout(closeTimer);
  }, [drawerOpen]);

  // Close drawer cleanly when resizing up to desktop so scroll lock never sticks.
  useEffect(() => {
    if (!drawerOpen) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const handleChange = () => {
      if (mq.matches) onCloseDrawer();
    };
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, [drawerOpen, onCloseDrawer]);

  // Ensure the group containing the active slug is always expanded.
  useEffect(() => {
    if (!activeSlug) return;
    const owner = allGroups.find((g) => g.items.some((item) => item.slug === activeSlug));
    if (!owner) return;
    setOpenMap((prev) => (prev[owner.id] ? prev : { ...prev, [owner.id]: true }));
  }, [activeSlug, allGroups]);

  // Accessible mobile drawer: Escape close, focus trap, jump-free scroll lock, focus restoration.
  useEffect(() => {
    if (!drawerOpen) return;

    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    const prevPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    document.body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }

    const focusRaf = window.requestAnimationFrame(() => {
      closeBtnRef.current?.focus({ preventScroll: true });
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseDrawer();
        return;
      }
      if (event.key !== 'Tab' || !drawerRef.current) return;

      const focusable = drawerRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusRaf);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      document.body.style.paddingRight = prevPaddingRight;
      if (!navigatingRef.current && openerRef.current?.isConnected) {
        openerRef.current.focus({ preventScroll: true });
      }
    };
  }, [drawerOpen, onCloseDrawer]);

  const handleToggle = (id: string) => {
    setOpenMap((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));
  };

  const handleNavigate = () => {
    navigatingRef.current = true;
    onCloseDrawer();
  };

  return (
    <>
      <aside className={styles.sidebarDesktop} aria-label="Sidebar">
        <SidebarContent
          nav={nav}
          activeSlug={activeSlug}
          openMap={openMap}
          onToggle={handleToggle}
        />
      </aside>

      {mounted && (
        <>
          <div
            className={`${styles.drawerScrim} ${visible ? styles.drawerScrimOpen : ''}`}
            onClick={onCloseDrawer}
            aria-hidden="true"
          />
          <div
            ref={drawerRef}
            id="docs-mobile-drawer"
            role="dialog"
            aria-modal="true"
            aria-hidden={!visible}
            aria-label="Documentation navigation"
            className={`${styles.drawerPanel} ${visible ? styles.drawerPanelOpen : ''}`}
          >
            <div className={styles.drawerHeader}>
              <span className={styles.drawerTitle}>Business OS Docs</span>
              <button
                ref={closeBtnRef}
                type="button"
                className={styles.drawerCloseButton}
                onClick={onCloseDrawer}
                aria-label="Close navigation menu"
              >
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M5 5L15 15M15 5L5 15"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
            <div className={styles.drawerBody}>
              <div className={styles.drawerScopeRow}>
                <Link href="/docs" className={styles.filterChip} onClick={handleNavigate}>
                  Workspace
                </Link>
                <Link
                  href="/docs#portal-guides"
                  className={styles.filterChip}
                  onClick={handleNavigate}
                >
                  Portal
                </Link>
                <Link
                  href="/docs#start-by-role"
                  className={styles.filterChip}
                  onClick={handleNavigate}
                >
                  Roles
                </Link>
                <Link href="/docs/edit" className={styles.filterChip} onClick={handleNavigate}>
                  CMS Edit
                </Link>
              </div>
              <SidebarContent
                nav={nav}
                activeSlug={activeSlug}
                openMap={openMap}
                onToggle={handleToggle}
                onNavigate={handleNavigate}
              />
            </div>
          </div>
        </>
      )}
    </>
  );
}
