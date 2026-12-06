import type { ReactNode } from 'react';

export interface HubLayoutProps {
  /** `NavEntry.id` of the hub, for example `core.payments`. Its tabs come from the registry. */
  entryId: string;
  /** Page title. */
  title: string;
  /** `href` of the tab being shown. */
  activeHref: string;
  can: (permission: string) => boolean;
  /** Buttons on the right of the header. */
  actions?: ReactNode;
  children: ReactNode;
}

export function HubLayout(_props: HubLayoutProps): React.JSX.Element {
  throw new Error('not implemented');
}

/** The one-line explanation under a hub's tabs. Optional; a page that has none leaves it out. */
export function HubDescription(_props: { children: ReactNode }): React.JSX.Element {
  throw new Error('not implemented');
}
