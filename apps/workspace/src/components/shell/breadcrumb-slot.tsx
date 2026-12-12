'use client';

import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// Constant boolean context: never holds React state so mounting the Header slot never triggers a
// parent state update above a hydrating streamed Suspense page segment.
const BreadcrumbShellContext = createContext(false);

let activeSlot: HTMLDivElement | null = null;
const slotListeners = new Set<() => void>();

function setActiveSlot(node: HTMLDivElement | null) {
  if (activeSlot === node) return;
  activeSlot = node;
  for (const listener of slotListeners) listener();
}

function subscribeSlot(listener: () => void) {
  slotListeners.add(listener);
  return () => {
    slotListeners.delete(listener);
  };
}

function getClientSlot() {
  return activeSlot;
}

function getServerSlot() {
  return null;
}

export function BreadcrumbProvider({ children }: { children: ReactNode }) {
  return <BreadcrumbShellContext.Provider value={true}>{children}</BreadcrumbShellContext.Provider>;
}

export function BreadcrumbSlot() {
  return <div data-breadcrumb-slot ref={setActiveSlot} />;
}

/** Outside the workspace shell (standalone pages/tests), keep the trail in its original place. */
export function BreadcrumbPortal({ children }: { children: ReactNode }) {
  const inShell = useContext(BreadcrumbShellContext);
  const target = useSyncExternalStore(subscribeSlot, getClientSlot, getServerSlot);
  useEffect(() => {
    // Keep the current page visible when the full trail is wider than the navbar.
    target?.scrollTo?.({ left: target.scrollWidth });
  }, [target, children]);
  if (!inShell) return children;
  return target ? createPortal(children, target) : null;
}
