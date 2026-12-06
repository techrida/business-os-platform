// The payment term frozen on a quotation version at submit (C18, 0871). The submit writes it; the PDF render and the
// portal quotation view prefer its name over the live term, so renaming a term does not change a sent quotation.
import { type PaymentTermSnapshot } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';

/** The term as it stands now, to store on the version at submit; null without a term or when it is gone. */
export async function paymentTermSnapshotOf(
  _tx: DbTransaction,
  _scope: TxScope,
  _paymentTermId: string | null,
): Promise<PaymentTermSnapshot | null> {
  throw new Error('not implemented');
}

/** The term name a document shows: the snapshot's when there is one, else the live term's. */
export function termNameFor(
  _snapshot: unknown,
  _live: { name: string } | null,
): { name: string } | null {
  throw new Error('not implemented');
}
