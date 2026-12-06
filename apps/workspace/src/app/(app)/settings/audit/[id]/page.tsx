import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Audit event · Business OS' };

export default async function AuditEventPage(_props: { params: Promise<{ id: string }> }) {
  await Promise.resolve();
  throw new Error('not implemented');
}
