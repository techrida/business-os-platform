import type { Metadata } from 'next';

// One employee's leave balances and ledger (P7 unit H11).

export const metadata: Metadata = { title: 'Leave balance · Business OS' };

export default async function LeaveBalancePage(_props: {
  params: Promise<{ employeeId: string }>;
  searchParams: Promise<{ year?: string }>;
}): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
