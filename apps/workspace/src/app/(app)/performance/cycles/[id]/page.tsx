import type { Metadata } from 'next';

// One review cycle (P7 unit H24): its phase moves, details, participants and reviews.

export const metadata: Metadata = { title: 'Review cycle · Business OS' };

export default async function PerformanceCyclePage(_props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
