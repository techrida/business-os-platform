import type { Metadata } from 'next';

// One performance template (P7 unit H24): edit and publish its latest version, see the earlier ones.

export const metadata: Metadata = { title: 'Performance template · Business OS' };

export default async function PerformanceTemplatePage(_props: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
