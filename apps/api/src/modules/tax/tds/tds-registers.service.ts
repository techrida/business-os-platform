// TdsRegistersService (P7 unit F20): the two TDS registers of one date range. Serves:
// - "sales/purchase registers" (US-607): TDS deducted from vendors on bills, and TDS withheld by customers on
//   receipts, each totalling to the documents;
// - "credit/debit treatment": a vendor credit note counts negative, as in the purchase VAT register;
// - "exports and audit": an export writes tax.tds_register.exported;
// - "amounts are exact": money stays text and decimal.js, never Number().
// Bills and receipts are entity-owned (scoped(scope)); withholding_codes is tenant-level (tenant_id only).
import {
  basisPointsToPercent,
  type TdsRegister,
  type TdsRegisterDto,
  type TdsRegisterQuery,
  type TdsRegisterRow,
} from '@bos/contracts';
import {
  customers,
  payments,
  scoped,
  vendorBillLines,
  vendorBills,
  vendors,
  withholdingCodes,
} from '@bos/db';
import { parseDecimal, toNpr, type Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, between, eq, gt, inArray, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { principal, type Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import {
  requestTx,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';

/** Bills whose TDS counts: approved and onward, never voided, rejected or still in approval (as the VAT register). */
const TDS_BILL_STATUSES = ['approved', 'partially_paid', 'paid'] as const;

/** Who is calling the register routes, read from the request store; same body as WithholdingCodesCaller. */
@Injectable()
export class TdsRegistersCaller {
  current(): { scope: TxScope; actor: Actor; principal: Principal } {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}

@Injectable()
export class TdsRegistersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: TdsRegistersCaller,
    private readonly audit: AuditService,
  ) {}

  /** One register for the range. Not READ_ONLY: an export writes an audit row in the same transaction. */
  register(register: TdsRegister, query: TdsRegisterQuery): Promise<TdsRegisterDto> {
    throw new Error('not implemented');
  }
}
