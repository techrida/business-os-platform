'use client';

import type { EvidenceKind } from '@bos/contracts';

import type { UploadedFileItem } from '@/app/(portal)/projects/_components/direct-file-upload';

// The documents the company needs with an acceptance (C28): one block per kind, each with its files, number and date.
// Files upload as they are chosen and the form waits until each scan says clean; the hidden `evidence` field carries
// the result to the server action.

export const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  purchase_order: 'Purchase order',
  contract: 'Signed contract',
  signed_quote: 'Signed quotation',
};

export interface EvidenceDraft {
  kind: EvidenceKind;
  files: UploadedFileItem[];
  reference: string;
  date: string;
}

/** The JSON the server action reads from the hidden `evidence` field: kinds with at least one file. */
export function evidenceJson(_drafts: readonly EvidenceDraft[]): string {
  throw new Error('not implemented');
}

/** True while a file is uploading or its scan has not finished, or a file was rejected: the form must wait. */
export function evidenceBlocked(_drafts: readonly EvidenceDraft[], _uploading: boolean): boolean {
  throw new Error('not implemented');
}

/** `Checking the file...` while any file's scan runs, else empty. */
export function scanStatusText(_drafts: readonly EvidenceDraft[]): string {
  throw new Error('not implemented');
}

export function EvidenceUploadFields(_props: {
  quotationId: string;
  /** The kinds the company needs (`view.evidenceNeeded`), in that order. */
  kinds: readonly EvidenceKind[];
  error?: string | undefined;
  disabled?: boolean;
  onBlockedChange: (blocked: boolean) => void;
}) {
  return null;
}
