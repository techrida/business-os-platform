import type { Metadata } from 'next';

import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { requireStaffSession } from '@/lib/bff';
import type { RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { renderVerificationQueue } from '../../verification/verification-queue';

export const metadata: Metadata = { title: 'Vendor verification · Business OS' };
export const dynamic = 'force-dynamic';

/** The Verification tab of the Vendors hub: the verification list limited to vendor cases. */
export default async function VendorVerificationPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const session = await requireStaffSession('/vendors/verification');
  const params = await searchParams;
  const can = await getPermissionCheck(session);
  return (
    <HubLayout
      entryId="core.vendors"
      title="Verification"
      activeHref="/vendors/verification"
      can={can}
    >
      <HubDescription>Review vendor documents and track verification decisions.</HubDescription>
      {await renderVerificationQueue(session, params, {
        basePath: '/vendors/verification',
        partyKind: 'vendor',
      })}
    </HubLayout>
  );
}
