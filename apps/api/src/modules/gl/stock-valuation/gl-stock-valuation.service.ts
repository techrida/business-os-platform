import type {
  StartStockValuationBody,
  StockValuationDto,
} from '@bos/contracts';
import { glBooks } from '@bos/db';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import type { StockValuationSource } from './stock-valuation.source';

export const STOCK_VALUATION_ERROR_CODES = {
  stock_valuation_already_started: HttpStatus.CONFLICT,
  stock_valuation_not_available: HttpStatus.CONFLICT,
  stock_valuation_links_missing: HttpStatus.CONFLICT,
} as const;
export type StockValuationErrorCode = keyof typeof STOCK_VALUATION_ERROR_CODES;

export class StockValuationError extends HttpException {
  constructor(
    readonly code: StockValuationErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, STOCK_VALUATION_ERROR_CODES[code]);
  }
}

@Injectable()
export class GlStockValuationService {
  private source: StockValuationSource | null = null;

  registerSource(source: StockValuationSource): void {
    if (this.source !== null) throw new Error('a stock valuation source is already registered');
    this.source = source;
  }

  hasSource(): boolean {
    return this.source !== null;
  }

  stockBillLineIds(tx: DbTransaction, scope: TxScope, vendorBillId: string): Promise<string[]> {
    if (this.source === null) return Promise.resolve([]);
    return this.source.stockBillLineIds(tx, scope, vendorBillId);
  }

  async postsFrom(tx: DbTransaction, scope: TxScope): Promise<string | null> {
    const [row] = await tx
      .select({ stockValuationStartDate: glBooks.stockValuationStartDate })
      .from(glBooks)
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      )
      .limit(1);
    return row?.stockValuationStartDate ?? null;
  }

  read(_scope: TxScope, _actor: Actor): Promise<StockValuationDto> {
    throw new Error('not implemented');
  }

  start(
    _scope: TxScope,
    _actor: Actor,
    _key: string,
    _body: StartStockValuationBody,
  ): Promise<StockValuationDto> {
    throw new Error('not implemented');
  }
}
