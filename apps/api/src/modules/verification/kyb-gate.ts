// KYB payment gate (Unit 1): customers may use the portal before KYB is approved, but submitting invoice
// payments requires an approved KYB case. One rule (verification.rules.ts) and one message for the payment proof
// upload and payment submit routes.
import { verificationCases } from '@bos/db';
import { ForbiddenException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../platform/db/db.module';
import { isKybVerified } from './verification.rules';

export const KYB_NOT_VERIFIED_CODE = 'kyb_not_verified';
export const KYB_PAYMENT_MESSAGE = 'Complete KYB verification before submitting invoice payments.';

export const kybNotVerified = (): ForbiddenException =>
  new ForbiddenException({ code: KYB_NOT_VERIFIED_CODE, message: KYB_PAYMENT_MESSAGE });

/** The customer's KYB case status, or null when no case has been started. */
export async function customerKybStatus(
  db: Db | DbTransaction,
  tenantId: string,
  partyId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ status: verificationCases.status })
    .from(verificationCases)
    .where(and(eq(verificationCases.tenantId, tenantId), eq(verificationCases.partyId, partyId)))
    .limit(1);
  return row?.status ?? null;
}

/** 403 `kyb_not_verified` unless the customer's KYB case is approved. */
export async function assertCustomerKybVerified(
  db: Db | DbTransaction,
  tenantId: string,
  partyId: string,
): Promise<void> {
  if (!isKybVerified(await customerKybStatus(db, tenantId, partyId))) throw kybNotVerified();
}
