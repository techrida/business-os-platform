import type { StartStockValuationBody, StockValuationDto } from '@bos/contracts';
import { glAccountLinks, glBooks } from '@bos/db';
import { ConflictException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { TenantRunner } from '../../../platform/db/tenant-run';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';
import { lockBooks } from '../engine/books-lock';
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

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tenants: TenantRunner,
    private readonly audit: AuditService,
    private readonly linkOwners: GlLinkOwnerRegistry,
  ) {}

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

  read(scope: TxScope, actor: Actor): Promise<StockValuationDto> {
    return this.tenants.runInTenant(scope, actor, (tx) => this.view(tx, scope), READ_ONLY);
  }

  start(
    scope: TxScope,
    actor: Actor,
    key: string,
    body: StartStockValuationBody,
  ): Promise<StockValuationDto> {
    return withTx(this.db, scope, actor, async (tx) => {
      const result = await withIdempotency(
        tx,
        {
          command: 'gl.stock_valuation.start',
          key,
          body: { body, organizationId: scope.organizationId },
        },
        async () => ({
          status: 200,
          response: await this.startWithin(tx, scope, actor, body),
        }),
      );
      return result.response;
    });
  }

  private async startWithin(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    body: StartStockValuationBody,
  ): Promise<StockValuationDto> {
    await tx
      .insert(glBooks)
      .values({ ...scope })
      .onConflictDoNothing();
    await lockBooks(tx, scope, 'exclusive');

    const [row] = await tx
      .select({
        stockValuationStartDate: glBooks.stockValuationStartDate,
        version: glBooks.version,
      })
      .from(glBooks)
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      )
      .limit(1);
    if (row === undefined) throw new Error('books row disappeared while it was locked');
    if (row.version !== body.expectedVersion) {
      throw new ConflictException({
        code: 'conflict',
        message: 'The books changed since you opened this page',
      });
    }
    if (row.stockValuationStartDate !== null) {
      throw new StockValuationError(
        'stock_valuation_already_started',
        `Stock valuation started on ${row.stockValuationStartDate}`,
      );
    }
    if (this.source === null) {
      throw new StockValuationError(
        'stock_valuation_not_available',
        'Stock valuation is not available yet',
      );
    }

    const missing = await this.missingInventoryLinks(tx, scope);
    if (missing.length > 0) {
      const labels = missing.slice(0, 20).map((item) => item.label);
      if (missing.length > labels.length) labels.push(`and ${missing.length - labels.length} more`);
      throw new StockValuationError(
        'stock_valuation_links_missing',
        'Some item categories have no inventory account',
        { categories: labels.join('; ') },
      );
    }

    const { adjustmentId } = await this.source.activate(tx, scope, actor, body.startDate);
    await tx
      .update(glBooks)
      .set({
        stockValuationStartDate: body.startDate,
        version: sql`${glBooks.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      );
    await this.audit.record(tx, {
      action: 'gl.books.stock_valuation_started',
      entityType: 'gl_books',
      entityId: scope.organizationId,
      before: { startDate: null },
      after: { startDate: body.startDate, adjustmentId },
    });
    return this.view(tx, scope);
  }

  private async view(tx: DbTransaction, scope: TxScope): Promise<StockValuationDto> {
    const [row] = await tx
      .select({
        stockValuationStartDate: glBooks.stockValuationStartDate,
        version: glBooks.version,
      })
      .from(glBooks)
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      )
      .limit(1);
    return {
      startDate: row?.stockValuationStartDate ?? null,
      available: this.source !== null,
      categoriesMissingLinks: await this.missingInventoryLinks(tx, scope),
      version: row?.version ?? 1,
    };
  }

  private async missingInventoryLinks(
    tx: DbTransaction,
    scope: TxScope,
  ): Promise<{ ownerId: string; label: string }[]> {
    const owner = this.linkOwners
      .sources()
      .find((source) => source.ownerType === 'catalog_category');
    if (owner === undefined) return [];
    const rows = (await owner.listRows(tx, scope)).filter((row) => row.active);
    const linkedRows = await tx
      .select({ ownerId: glAccountLinks.ownerId })
      .from(glAccountLinks)
      .where(
        and(
          eq(glAccountLinks.tenantId, scope.tenantId),
          eq(glAccountLinks.organizationId, scope.organizationId),
          eq(glAccountLinks.ownerType, 'catalog_category'),
          eq(glAccountLinks.purpose, 'inventory'),
        ),
      );
    const linked = new Set(linkedRows.map((row) => row.ownerId));
    return rows
      .filter((row) => !linked.has(row.ownerId))
      .map(({ ownerId, label }) => ({ ownerId, label }));
  }
}
