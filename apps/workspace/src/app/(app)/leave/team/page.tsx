import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Team leave · Business OS' };
export const dynamic = 'force-dynamic';

export default async function TeamLeavePage(_props: {
  searchParams: Promise<{ month?: string }>;
}): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
