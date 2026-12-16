import type { PostingEventV2, TaxPaymentKind } from '@bos/contracts';
import type { PayoutLineRow, PayoutRow } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';
import type {
  PayoutPayeeDescriber,
  PayoutPayeeHandler,
  PayoutProofOwner,
} from '../../payouts/payouts.service';

export const TAX_PAYEE_NAME = 'Inland Revenue Department';
export const TAX_PAYMENT_OWNER_TYPE = 'tax_payment';
export const TAX_PAYMENTS_CLOCK = Symbol('TAX_PAYMENTS_CLOCK');

export function taxPaymentPostingEvent(
  _payout: PayoutRow,
  _payments: readonly { kind: TaxPaymentKind; amount: string; periodName: string }[],
): PostingEventV2 {
  throw new Error('not implemented');
}
export function taxPaymentReversalEvent(_payout: PayoutRow, _today: string): PostingEventV2 {
  throw new Error('not implemented');
}

@Injectable()
export class TaxAuthorityPayeeHandler implements PayoutPayeeHandler {
  readonly payeeKind = 'tax_authority' as const;
  readonly describer: PayoutPayeeDescriber;
  constructor(
    private readonly ledger: LedgerService,
    @Optional() @Inject(TAX_PAYMENTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {
    this.describer = {
      payeeNames: () => Promise.reject(new Error('not implemented')),
      lineLabels: () => Promise.reject(new Error('not implemented')),
    };
  }
  onConfirmed(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _payout: PayoutRow,
    _lines: PayoutLineRow[],
  ): Promise<void> {
    throw new Error('not implemented');
  }
  onReversed(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _payout: PayoutRow,
    _lines: PayoutLineRow[],
    _reason: string,
  ): Promise<void> {
    throw new Error('not implemented');
  }
  proofOwner(_payout: PayoutRow): PayoutProofOwner {
    throw new Error('not implemented');
  }
}
