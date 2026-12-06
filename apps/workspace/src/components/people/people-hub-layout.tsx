// The page frame of a People hub (P7, H01; plan names/people/ui.md section 1c): the header, then the scope tabs the
// viewer may open, drawn only when there are at least two.
import type { ReactNode } from 'react';

import { Page, PageHeader } from '@/components/ui/page';
import { TabNav } from '@/components/ui/tab-nav';
import { type PeopleHubId, type PeopleViewer, peopleHubTabs } from '@/lib/people-hubs';

export interface PeopleHubLayoutProps {
  hub: PeopleHubId;
  title: string;
  description?: string;
  /** `href` of the tab being shown. */
  activeHref: string;
  viewer: PeopleViewer;
  /** Buttons on the right of the header. */
  actions?: ReactNode;
  children: ReactNode;
}

export function PeopleHubLayout(props: PeopleHubLayoutProps): React.JSX.Element {
  const tabs = peopleHubTabs(props.hub, props.viewer);
  return (
    <Page>
      <PageHeader title={props.title} description={props.description} actions={props.actions} />
      {tabs.length >= 2 ? (
        <TabNav
          label={props.title}
          items={tabs.map((t) => ({ href: t.href, label: t.label }))}
          activeHref={props.activeHref}
        />
      ) : null}
      {props.children}
    </Page>
  );
}
