'use client';

import type { EvidenceKind } from '@bos/contracts';

/**
 * Send the documents the company still needs after the customer accepted (C28), until staff confirm the evidence.
 * Shown only on an accepted quotation whose evidence is pending and still needs a kind.
 */
export function AddEvidencePanel(_props: {
  quotationId: string;
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
  kinds: readonly EvidenceKind[];
  reloadHref: string;
}) {
  return null;
}
