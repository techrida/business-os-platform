import type { Metadata } from 'next';

import type { RawParams } from '@/lib/list-params';

export const metadata: Metadata = { title: 'Connection calls · Business OS' };
export const dynamic = 'force-dynamic';

export default async function ConnectionCallsPage({
  params: _params,
  searchParams: _searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<RawParams>;
}) {
  throw new Error('not implemented');
}
