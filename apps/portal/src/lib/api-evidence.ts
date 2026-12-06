import 'server-only';

import type {
  CustomerQuotationView,
  PortalAddEvidenceBody,
  PortalEvidenceUploadStatus,
} from '@bos/contracts';

import type { Session } from './session';

// Server-only calls for the customer's evidence files on a quotation version (C28): upload, scan state, and a missing
// document after the acceptance. Copies the project upload calls (api-projects.ts).

/** Uploads one evidence file of a quotation version: declare it, then stream its bytes. */
export function uploadPortalEvidenceFile(
  _session: Session,
  _versionId: string,
  _file: { filename: string; mime: string; size: number; body: ReadableStream<Uint8Array> },
): Promise<{ documentId: string; versionId: string; status: string; scannedAt: string | null }> {
  throw new Error('not implemented');
}

/** The scan state of an evidence file the customer uploaded to this version. */
export function getPortalEvidenceUploadStatus(
  _session: Session,
  _versionId: string,
  _documentId: string,
): Promise<PortalEvidenceUploadStatus> {
  throw new Error('not implemented');
}

/** A missing document after the acceptance (`POST /v1/portal/quotations/:id/evidence`). */
export function addPortalEvidence(
  _session: Session,
  _versionId: string,
  _body: PortalAddEvidenceBody,
  _idempotencyKey: string,
): Promise<CustomerQuotationView> {
  throw new Error('not implemented');
}
