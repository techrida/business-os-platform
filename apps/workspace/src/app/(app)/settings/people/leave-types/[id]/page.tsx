import type { Metadata } from 'next';

// One leave type (P7 unit H11): its details and its dated rules.

export const metadata: Metadata = { title: 'Leave type · Business OS' };

export default async function LeaveTypePage(_props: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
