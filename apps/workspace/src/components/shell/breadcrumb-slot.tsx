'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

const subscribeNoop = () => () => {};
const getClientHydrated = () => true;
const getServerHydrated = () => false;

const BreadcrumbContext = createContext<{
  target: HTMLDivElement | null;
  setTarget: (target: HTMLDivElement | null) => void;
} | null>(null);

export function BreadcrumbProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <BreadcrumbContext.Provider value={{ target, setTarget }}>
      {children}
    </BreadcrumbContext.Provider>
  );
}

export function BreadcrumbSlot() {
  const context = useContext(BreadcrumbContext);
  return <div data-breadcrumb-slot ref={context?.setTarget} />;
}

/** Outside the workspace shell (standalone pages/tests), keep the trail in its original place. */
export function BreadcrumbPortal({ children }: { children: ReactNode }) {
  const context = useContext(BreadcrumbContext);
  // Defer portal output until after hydration: the Header sibling can mount and populate
  // `context.target` before a streamed page segment finishes hydrating, which would otherwise
  // mismatch SSR's `null` return and force React to discard the streamed tree.
  const hydrated = useSyncExternalStore(subscribeNoop, getClientHydrated, getServerHydrated);
  const target = hydrated ? (context?.target ?? null) : null;
  useEffect(() => {
    // Keep the current page visible when the full trail is wider than the navbar.
    target?.scrollTo?.({ left: target.scrollWidth });
  }, [target, children]);
  if (!context) return children;
  return target ? createPortal(children, target) : null;
}
