import type { Metadata } from 'next';

// Leave > Balances (P7 unit H11): every employee's balance per active leave type in one leave year.

export const metadata: Metadata = { title: 'Leave · Business OS' };

export default async function LeaveAdminPage(_props: {
  searchParams: Promise<{ year?: string }>;
}): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
