'use client';

export interface PortalTab {
  label: string;
  href: string;
  owns: readonly string[];
}

/** A row of tabs under a page head; the tab whose `owns` covers the current path is marked. */
export function PortalTabs(_props: {
  label: string;
  tabs: readonly PortalTab[];
}): React.JSX.Element {
  throw new Error('not implemented');
}
