import type { Metadata } from 'next';

import { GoLiveList } from '@/components/people/go-live/go-live-list';
import { Page, PageHeader } from '@/components/ui/page';
import { getPeopleGoLive } from '@/lib/api-people-retention';

import { BackToSettings } from '../../_components/back-link';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';

export const metadata: Metadata = { title: 'Go-live checklist · Business OS' };

export default async function PeopleGoLiveSettingsPage() {
  const session = await requireSection('people.go-live');
  const loaded = await section('view the go-live checklist', () => getPeopleGoLive(session));

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Go-live checklist"
        description="What is still empty or unconfirmed before real use."
      />
      {loaded.ok ? (
        <GoLiveList checklist={loaded.data} />
      ) : (
        <SectionError message={loaded.message} />
      )}
    </Page>
  );
}
