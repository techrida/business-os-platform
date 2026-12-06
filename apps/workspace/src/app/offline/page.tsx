import type { Metadata } from 'next';

import { NoticeCard } from '@/components/shell/notice-card';
import { CenteredPage } from '@/components/ui/centered-page';

import { OfflineRetry } from './offline-retry';

export const metadata: Metadata = { title: 'Offline - Business OS' };

/**
 * What the service worker shows when a page cannot be fetched (public/sw.js). It must work with no network:
 * no data read, no image; its style and script files are stored with it.
 */
export default function OfflinePage() {
  return (
    <CenteredPage>
      <NoticeCard title="You are offline" actions={<OfflineRetry />}>
        <p>The connection is lost. This page will try again when it is back.</p>
      </NoticeCard>
    </CenteredPage>
  );
}
