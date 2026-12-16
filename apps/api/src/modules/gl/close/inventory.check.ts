import type { CloseCheckResult } from '@bos/contracts';
import { glAccountRoles, glBooks, scoped } from '@bos/db';
import { moneyToString, parseMoney } from '@bos/money-rules';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { StockCloseReadService } from '../../payables/bills/stock-match/stock-close-read.service';
import { CloseCheckRegistry, type CloseCheck } from '../periods/close-check.registry';

const money = (text: string) => moneyToString(parseMoney(text));

@Injectable()
export class InventoryCloseCheck implements CloseCheck, OnModuleInit {
  readonly key = 'inventory' as const;

  constructor(
    private readonly registry: CloseCheckRegistry,
    private readonly stock: StockCloseReadService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(
    tx: DbTransaction,
    scope: TxScope,
    period: { id: string; startDate: string; endDate: string },
  ): Promise<CloseCheckResult> {
    const [books] = await tx
      .select({
        currentGeneration: glBooks.currentGeneration,
        stockValuationStartDate: glBooks.stockValuationStartDate,
      })
      .from(glBooks)
      .where(scoped(scope).where(glBooks));
    if (
      books === undefined ||
      books.stockValuationStartDate === null ||
      books.stockValuationStartDate > period.endDate
    ) {
      return {
        ok: true,
        blockers: 0,
        detail: 'Stock is not valued in the books for this month',
      };
    }

    const check = await this.stock.closeCheck(scope, period.endDate);

    const inventoryRows = await tx.execute<{ total: string }>(sql`
      SELECT coalesce(sum(jl.debit_npr - jl.credit_npr), 0)::text AS total
      FROM app.journal_lines jl
      WHERE jl.tenant_id = ${scope.tenantId} AND jl.organization_id = ${scope.organizationId}
        AND jl.generation = ${books.currentGeneration}
        AND jl.accounting_date <= ${period.endDate}
        AND jl.gl_account_id IN (
          SELECT gl_account_id FROM app.gl_account_links
          WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
            AND purpose = 'inventory')`);
    const inventoryNpr = inventoryRows.rows[0]?.total ?? '0';

    const [grniRole] = await tx
      .select({ glAccountId: glAccountRoles.glAccountId })
      .from(glAccountRoles)
      .where(
        scoped(scope).where(
          glAccountRoles,
          and(
            eq(glAccountRoles.roleKey, 'grni'),
            sql`${glAccountRoles.effectiveFrom} <= ${period.endDate}`,
          ),
        ),
      )
      .orderBy(desc(glAccountRoles.effectiveFrom))
      .limit(1);
    let grniNpr = '0.00';
    if (grniRole !== undefined) {
      const grniRows = await tx.execute<{ total: string }>(sql`
        SELECT coalesce(sum(jl.credit_npr - jl.debit_npr), 0)::text AS total
        FROM app.journal_lines jl
        WHERE jl.tenant_id = ${scope.tenantId} AND jl.organization_id = ${scope.organizationId}
          AND jl.generation = ${books.currentGeneration}
          AND jl.accounting_date <= ${period.endDate}
          AND jl.gl_account_id = ${grniRole.glAccountId}`);
      grniNpr = grniRows.rows[0]?.total ?? '0.00';
    }

    const stockValue = money(check.stockValueNpr);
    const inventory = money(inventoryNpr);
    const clearing = money(check.receiptClearingTotalNpr);
    const grni = money(grniNpr);
    const stockOk = stockValue === inventory;
    const grniOk = clearing === grni;
    const waiting = check.unapprovedAdjustments.length;
    const blockers = (stockOk ? 0 : 1) + (grniOk ? 0 : 1) + waiting;
    if (blockers === 0) {
      return {
        ok: true,
        blockers: 0,
        detail: `Stock agrees with the inventory accounts at NPR ${inventory}; receipt clearing agrees at NPR ${grni}`,
      };
    }
    const parts: string[] = [];
    if (!stockOk) {
      parts.push(`Stock ledger NPR ${stockValue}, inventory accounts NPR ${inventory}`);
    }
    if (!grniOk) {
      parts.push(`Open receipts NPR ${clearing}, receipt clearing account NPR ${grni}`);
    }
    if (waiting > 0) {
      parts.push(`${waiting} stock adjustment(s) waiting for approval`);
    }
    return { ok: false, blockers, detail: parts.join('; ') };
  }
}
