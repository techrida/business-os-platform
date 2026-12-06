// The payment term frozen on a quotation version at submit (C18, 0871). The submit writes it; the PDF render and the
// portal quotation view prefer its name over the live term, so renaming a term does not change a sent quotation.
import { PaymentTermSnapshotSchema, type PaymentTermSnapshot } from '@bos/contracts';
import { paymentTerms } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';

/** The term as it stands now, to store on the version at submit; null without a term or when it is gone. */
export async function paymentTermSnapshotOf(
  tx: DbTransaction,
  scope: TxScope,
  paymentTermId: string | null,
): Promise<PaymentTermSnapshot | null> {
  if (paymentTermId === null) return null;
  const [term] = await tx
    .select({
      id: paymentTerms.id,
      code: paymentTerms.code,
      name: paymentTerms.name,
      netDays: paymentTerms.netDays,
    })
    .from(paymentTerms)
    .where(and(eq(paymentTerms.tenantId, scope.tenantId), eq(paymentTerms.id, paymentTermId)))
    .limit(1);
  if (term === undefined) return null;
  return { id: term.id, code: term.code, name: term.name, netDays: term.netDays };
}

/** The term name a document shows: the snapshot's when there is one, else the live term's. */
export function termNameFor(
  snapshot: unknown,
  live: { name: string } | null,
): { name: string } | null {
  const parsed = PaymentTermSnapshotSchema.safeParse(snapshot);
  return parsed.success ? { name: parsed.data.name } : live;
}
