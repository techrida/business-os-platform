import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';

import { loadQuotation } from './load-quotation';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Checks that the quotation exists before `(detail)/loading.tsx` wraps the page in Suspense,
 * so a hard load of a missing id returns HTTP 404 instead of streaming HTTP 200 headers first.
 * Non-404 failures (403, 5xx) pass through so `page.tsx` renders its page-level alert.
 */
export default async function QuotationDetailLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const session = await requireStaffSession(`/quotations/${encodeURIComponent(id)}`);
  const loaded = await loadQuotation(session, id);
  if (!loaded.ok && failureOf(loaded.error).status === 404) notFound();
  return children;
}
