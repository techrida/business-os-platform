import type { Metadata } from 'next';

import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { requireStaffSession } from '@/lib/bff';
import type { RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { renderVerificationQueue } from '../../verification/verification-queue';

export const metadata: Metadata = { title: 'Customer verification · Business OS' };
export const dynamic = 'force-dynamic';

/** The Verification tab of the Customers hub: the verification list limited to customer cases. */
export default async function CustomerVerificationPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const session = await requireStaffSession('/customers/verification');
  const params = await searchParams;
  const can = await getPermissionCheck(session);
  return (
    <HubLayout
      entryId="core.customers"
      title="Verification"
      activeHref="/customers/verification"
      can={can}
    >
      <HubDescription>Review customer documents and track verification decisions.</HubDescription>
      {await renderVerificationQueue(session, params, {
        basePath: '/customers/verification',
        partyKind: 'customer',
      })}
    </HubLayout>
  );
}
