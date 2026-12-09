'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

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
  const target = context?.target;
  useEffect(() => {
    // Keep the current page visible when the full trail is wider than the navbar.
    target?.scrollTo?.({ left: target.scrollWidth });
  }, [target, children]);
  if (!context) return children;
  return context.target ? createPortal(children, context.target) : null;
}
