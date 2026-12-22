import type { Metadata } from 'next';

import { CmsApp, CmsLoginGate } from '@/components/cms';
import { requireCmsSession } from '@/lib/cms-auth';
import { listDocs } from '@/lib/docs-store';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Docs CMS · Business OS',
  description: 'Internal editor for Business OS documentation, screenshots, and annotations.',
  robots: { index: false, follow: false },
};

export default async function DocsEditPage() {
  const session = await requireCmsSession();

  if (!session) {
    return <CmsLoginGate />;
  }

  const initialDocs = await listDocs();
  return <CmsApp initialDocs={initialDocs} />;
}
