import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'API clients · Business OS' };
export const dynamic = 'force-dynamic';

export default async function ApiClientsPage(): Promise<never> {
  throw new Error('not implemented');
}
