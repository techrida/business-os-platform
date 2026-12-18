import { cache } from 'react';

import { getQuotation } from '@/components/p2/quotations/api';
import type { Session } from '@/lib/session';

/**
 * Per-request deduplicated quotation read shared between `(detail)/layout.tsx` (which resolves 404
 * before `(detail)/loading.tsx` flushes HTTP 200 headers) and `(detail)/page.tsx`.
 */
export const loadQuotation = cache((session: Session, id: string) =>
  getQuotation(session, id).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  ),
);
