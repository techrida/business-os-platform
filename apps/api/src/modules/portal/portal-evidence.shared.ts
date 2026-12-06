// What the portal accept and the portal add-evidence route share (C28): the upload grant check and the bell notice
// for each uploaded file. A file of its own so portal-respond.service.ts and portal-evidence.service.ts never import
// each other.
import { type EvidenceKind } from '@bos/contracts';
import { customers, quotations, scoped } from '@bos/db';
import { ForbiddenException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { type DbTransaction } from '../../platform/db/db.module';
import { type TxScope } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import { readPortalEvidenceFiles } from '../quotations/outcome/portal-evidence-files';

/** 403 unless the customer may upload documents (`portal.document.upload`): asked when evidence is sent. */
export function assertMayUpload(p: Principal): void {
  const decision = can(p, 'portal.document.upload');
  if (!decision.allowed) {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: decision.reason,
    });
  }
}

/** The words a notice uses for each evidence kind. */
const KIND_WORD: Record<EvidenceKind, string> = {
  purchase_order: 'purchase order',
  contract: 'signed contract',
  signed_quote: 'signed quotation',
};

/**
 * `quotation.po_uploaded` (C28): one bell notice per uploaded file to the quotation's owner and to Finance. The
 * stored dedupe key is per version and file; the notifications unique key adds the user (names/commercial/keys.md:146).
 * In-app only. The caller nudges after its transaction commits.
 */
export async function notifyEvidenceUploaded(
  tx: DbTransaction,
  notify: NotifyService,
  scope: TxScope,
  input: { versionId: string; quotationId: string; number: string; documentIds: readonly string[] },
): Promise<void> {
  const [q] = await tx
    .select({ ownerUserId: quotations.ownerUserId, customerPartyId: quotations.customerPartyId })
    .from(quotations)
    .where(scoped(scope).where(quotations, eq(quotations.id, input.quotationId)))
    .limit(1);
  const customer = await customerName(tx, scope, q?.customerPartyId ?? null);
  const files = await readPortalEvidenceFiles(tx, scope, input.versionId);
  const kindOf = new Map(files.map((f) => [f.documentId, f.kind]));
  for (const documentId of input.documentIds) {
    const notice = {
      title: `${customer} uploaded a file for quotation ${input.number}`,
      body: `${customer} uploaded a ${KIND_WORD[kindOf.get(documentId) ?? 'signed_quote']} for quotation ${input.number}. Confirm the evidence on the quotation.`,
      link: `/quotations/${input.quotationId}`,
      dedupeKey: `quotation.po_uploaded:${input.versionId}:${documentId}`,
    };
    if (q?.ownerUserId) await notify.notifyUser(tx, { userId: q.ownerUserId, ...notice });
    await notify.notifyRole(tx, 'finance', notice);
  }
}

/** The customer's legal name, as the outcome core reads it for its notices. */
async function customerName(
  tx: DbTransaction,
  scope: TxScope,
  customerPartyId: string | null,
): Promise<string> {
  if (customerPartyId === null) return 'The customer';
  const [row] = await tx
    .select({ legalName: customers.legalName })
    .from(customers)
    .where(and(eq(customers.tenantId, scope.tenantId), eq(customers.id, customerPartyId)));
  return row?.legalName ?? 'The customer';
}
