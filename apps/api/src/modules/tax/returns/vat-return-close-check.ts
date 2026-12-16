import { scoped, taxReturns } from '@bos/db';
import { and, desc, eq } from 'drizzle-orm';

import type { CloseCheck } from '../../gl/periods/close-check.registry';

export function vatReturnCloseCheck(): CloseCheck {
  return {
    key: 'vat_return_prepared',
    run: async (tx, scope, period) => {
      const [latest] = await tx
        .select({ status: taxReturns.status })
        .from(taxReturns)
        .where(
          scoped(scope).where(
            taxReturns,
            and(eq(taxReturns.kind, 'vat'), eq(taxReturns.fiscalPeriodId, period.id)),
          ),
        )
        .orderBy(desc(taxReturns.revision))
        .limit(1);
      if (latest?.status === 'filed') {
        return { ok: true, blockers: 0, detail: 'The VAT return is filed' };
      }
      if (latest?.status === 'prepared') {
        return { ok: true, blockers: 0, detail: 'The VAT return is prepared' };
      }
      return {
        ok: false,
        blockers: 1,
        detail: 'The VAT return for this month is not prepared',
        link: '/tax/vat/' + period.id,
      };
    },
  };
}
