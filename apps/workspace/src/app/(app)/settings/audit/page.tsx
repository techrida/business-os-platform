import type { Metadata } from 'next';

import type { RawParams } from '@/lib/list-params';

export const metadata: Metadata = { title: 'Audit log · Business OS' };

export default async function AuditLogPage(_props: { searchParams: Promise<RawParams> }) {
  await Promise.resolve();
  throw new Error('not implemented');
}
