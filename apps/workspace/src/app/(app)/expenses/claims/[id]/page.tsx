import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Expense claim · Business OS' };

export default function ExpenseClaimPage(_props: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
