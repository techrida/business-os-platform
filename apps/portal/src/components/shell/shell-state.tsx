'use client';

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import { Icon } from '@/components/ui/icon';

import styles from './shell.module.css';

/**
 * The portal shell's client state: the sidebar collapse (wide screens) and the drawer (under 768px).
 * The state lives in a small store outside React, so the context value never changes, and the
 * stylesheet reads data attributes on the frame for the rest.
 */

export const SIDEBAR_ID = 'app-sidebar';
const MENU_BUTTON_ID = 'shell-menu-button';
const DRAWER_CLOSE_ID = 'shell-drawer-close';

export interface ShellView {
  collapsed: boolean;
  drawerOpen: boolean;
}

export interface ShellControls {
  toggleCollapsed: () => void;
  openDrawer: () => void;
  closeDrawer: () => void;
}

const INITIAL_VIEW: ShellView = { collapsed: false, drawerOpen: false };

interface ViewStore {
  get: () => ShellView;
  subscribe: (listener: () => void) => () => void;
  update: (next: (current: ShellView) => ShellView) => void;
}

interface ShellSource {
  store: ViewStore;
  controls: ShellControls;
}

function viewStore(): ViewStore {
  let current = INITIAL_VIEW;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(next) {
      const value = next(current);
      if (value.collapsed === current.collapsed && value.drawerOpen === current.drawerOpen) return;
      current = value;
      for (const listener of listeners) listener();
    },
  };
}

const ShellContext = createContext<ShellSource | null>(null);

function useSource(): ShellSource {
  const value = useContext(ShellContext);
  if (!value) throw new Error('Shell controls must be rendered inside <ShellFrame>.');
  return value;
}

/** The shell's actions. Reading them never makes a component draw again. */
export function useShellControls(): ShellControls {
  return useSource().controls;
}

/** One value of what the shell shows; the component draws again only when that value changes. */
export function useShellView<K extends keyof ShellView>(key: K): ShellView[K] {
  const { store } = useSource();
  return useSyncExternalStore(
    store.subscribe,
    () => store.get()[key],
    () => INITIAL_VIEW[key],
  );
}

export function ShellFrame({ children }: { children: ReactNode }) {
  const [source] = useState<ShellSource>(() => {
    const store = viewStore();
    return {
      store,
      controls: {
        toggleCollapsed: () => store.update((s) => ({ ...s, collapsed: !s.collapsed })),
        openDrawer: () => store.update((s) => ({ ...s, drawerOpen: true })),
        closeDrawer: () => store.update((s) => ({ ...s, drawerOpen: false })),
      },
    };
  });
  const collapsed = useSyncExternalStore(
    source.store.subscribe,
    () => source.store.get().collapsed,
    () => false,
  );
  const drawerOpen = useSyncExternalStore(
    source.store.subscribe,
    () => source.store.get().drawerOpen,
    () => false,
  );
  const wasOpen = useRef(false);

  // While the drawer is open: Escape closes it, and growing the window past the drawer
  // breakpoint closes it (the drawer does not exist at that width).
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') source.controls.closeDrawer();
    };
    const wide = window.matchMedia('(min-width: 768px)');
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) source.controls.closeDrawer();
    };
    document.addEventListener('keydown', onKey);
    wide.addEventListener('change', onChange);
    return () => {
      document.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', onChange);
    };
  }, [drawerOpen, source]);

  // Focus moves into the drawer when it opens and back to the menu button when it closes.
  useEffect(() => {
    if (drawerOpen) {
      document.getElementById(DRAWER_CLOSE_ID)?.focus();
    } else if (wasOpen.current) {
      document.getElementById(MENU_BUTTON_ID)?.focus();
    }
    wasOpen.current = drawerOpen;
  }, [drawerOpen]);

  return (
    <ShellContext.Provider value={source}>
      <div
        className={styles.frame}
        data-shell-collapsed={collapsed ? 'true' : 'false'}
        data-shell-drawer={drawerOpen ? 'open' : 'closed'}
      >
        {children}
        {/* Clicking outside the drawer closes it. Keyboard users have Escape and the close button. */}
        <button
          type="button"
          className={styles.scrim}
          tabIndex={-1}
          aria-hidden="true"
          onClick={source.controls.closeDrawer}
        />
      </div>
    </ShellContext.Provider>
  );
}

/** The column to the right of the sidebar. It is inert while the drawer is open (focus trap). */
export function ShellMain({ children }: { children: ReactNode }) {
  const drawerOpen = useShellView('drawerOpen');
  return (
    <div className={styles.column} inert={drawerOpen}>
      {children}
    </div>
  );
}

/** Wide screens: collapse the sidebar to the 108px rail, or expand it again. */
export function CollapseToggle() {
  const collapsed = useShellView('collapsed');
  const { toggleCollapsed } = useShellControls();
  return (
    <button
      type="button"
      className={`${styles.iconButton} ${styles.collapseToggle}`}
      aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      aria-expanded={!collapsed}
      aria-controls={SIDEBAR_ID}
      onClick={toggleCollapsed}
    >
      <Icon name={collapsed ? 'chevrons-right' : 'chevrons-left'} size={18} />
    </button>
  );
}

/** Phones: the menu button in the header that opens the drawer. */
export function MenuButton() {
  const drawerOpen = useShellView('drawerOpen');
  const { openDrawer } = useShellControls();
  return (
    <button
      type="button"
      id={MENU_BUTTON_ID}
      className={`${styles.iconButton} ${styles.menuButton}`}
      aria-label="Open menu"
      aria-expanded={drawerOpen}
      aria-controls={SIDEBAR_ID}
      onClick={openDrawer}
    >
      <Icon name="menu" size={20} />
    </button>
  );
}

/** Phones: the close button inside the drawer. */
export function DrawerCloseButton() {
  const { closeDrawer } = useShellControls();
  return (
    <button
      type="button"
      id={DRAWER_CLOSE_ID}
      className={`${styles.iconButton} ${styles.drawerClose}`}
      aria-label="Close menu"
      onClick={closeDrawer}
    >
      <Icon name="x" size={18} />
    </button>
  );
}
