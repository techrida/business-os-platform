import type { Metadata } from 'next';

import { Page, PageHeader } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import type { RawParams } from '@/lib/list-params';

import { renderVerificationQueue } from './verification-queue';

export const metadata: Metadata = { title: 'Verification · Business OS' };
export const dynamic = 'force-dynamic';

export default async function VerificationQueuePage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const session = await requireStaffSession('/verification');
  const params = await searchParams;

  return (
    <Page>
      <PageHeader
        title="Verification"
        description="Review customer documents and track verification decisions."
      />
      {await renderVerificationQueue(session, params, { basePath: '/verification' })}
    </Page>
  );
}
