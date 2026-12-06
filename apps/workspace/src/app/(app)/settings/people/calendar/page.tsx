import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Calendar and holidays · Business OS' };

export default async function CalendarSettingsPage(_props: {
  searchParams: Promise<{ year?: string; month?: string }>;
}): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
