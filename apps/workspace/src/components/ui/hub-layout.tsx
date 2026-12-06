import type { ReactNode } from 'react';

import { visibleTabs } from '@/lib/registry/assemble';

import styles from './hub-layout.module.css';
import { Page, PageHeader } from './page';
import { TabNav } from './tab-nav';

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

/** A hub page: the header, the URL tabs the person may open, then the page. Server-safe (`can` is a function). */
export function HubLayout({
  entryId,
  title,
  activeHref,
  can,
  actions,
  children,
}: HubLayoutProps): React.JSX.Element {
  const tabs = visibleTabs(entryId, can);
  return (
    <Page>
      <PageHeader title={title} actions={actions} />
      {tabs.length > 0 ? (
        <TabNav
          label={title}
          items={tabs.map((tab) => ({ href: tab.href, label: tab.label }))}
          activeHref={activeHref}
        />
      ) : null}
      {children}
    </Page>
  );
}

/** The one-line explanation under a hub's tabs. Optional; a page that has none leaves it out. */
export function HubDescription({ children }: { children: ReactNode }): React.JSX.Element {
  return <p className={styles.description}>{children}</p>;
}
