import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Check in · Business OS' };
export const dynamic = 'force-dynamic';

export default async function CheckInPage(): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
