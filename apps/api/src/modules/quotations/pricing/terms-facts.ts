// C09 (US-126): the database reads and the note rule behind a quotation version's terms facts. Each read runs on
// the caller's transaction.
import { partyAccounts } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';

/** The customer's agreed payment term on this entity, or null when the customer has none (or no account row). */
export async function readCustomerPaymentTermId(
  tx: DbTransaction,
  scope: TxScope,
  customerPartyId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ paymentTermId: partyAccounts.paymentTermId })
    .from(partyAccounts)
    .where(
      and(
        eq(partyAccounts.tenantId, scope.tenantId),
        eq(partyAccounts.organizationId, scope.organizationId),
        eq(partyAccounts.partyId, customerPartyId),
      ),
    )
    .limit(1);
  return row?.paymentTermId ?? null;
}

/** A ticked "Non-standard terms" box needs its note (400 non_standard_terms_note_required). */
export function assertNonStandardNote(
  nonStandardTerms: boolean,
  note: string | null | undefined,
): void {
  if (nonStandardTerms && (note ?? '').trim() === '') {
    throw new BadRequestException({
      code: 'non_standard_terms_note_required',
      message: 'Say what is different about these terms',
      details: { field: 'nonStandardTermsNote' },
    });
  }
}
