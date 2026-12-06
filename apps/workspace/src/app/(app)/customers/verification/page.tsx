import type { Metadata } from 'next';

import type { RawParams } from '@/lib/list-params';

export const metadata: Metadata = { title: 'Customer verification · Business OS' };
export const dynamic = 'force-dynamic';

export default function CustomerVerificationPage(_props: {
  searchParams: Promise<RawParams>;
}): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
