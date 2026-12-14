import type { OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { aliasedTable, and, count, eq, gte, lte } from 'drizzle-orm';
import { postingEvents, postingExceptions, scoped } from '@bos/db';
import { moneyToString, parseMoney } from '@bos/money-rules';

import { CloseCheckRegistry } from '../periods/close-check.registry';
import { GlPosterService } from '../engine/gl-poster.service';
import { TieOutRegistry } from '../engine/tie-out.registry';
import { readBooks } from '../engine/journal-builder';

@Injectable()
export class BooksCloseChecks implements OnModuleInit {
  constructor(
    private readonly registry: CloseCheckRegistry,
    private readonly poster: GlPosterService,
    private readonly tieOuts: TieOutRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'unposted_events',
      run: async (tx, scope, period) => {
        const n = await this.poster.unpostedCount(tx, scope, {
          from: period.startDate,
          to: period.endDate,
        });
        return {
          ok: n === 0,
          blockers: n,
          detail:
            n === 0 ? 'Every document is in the books' : `${n} documents are not in the books yet`,
          link: '/accounting/exceptions',
        };
      },
    });
    this.registry.register({
      key: 'posting_exceptions',
      run: async (tx, scope, period) => {
        const books = await readBooks(tx, scope);
        const event = aliasedTable(postingEvents, 'pe');
        const [row] = await tx
          .select({ total: count(postingExceptions.id) })
          .from(postingExceptions)
          .innerJoin(
            event,
            and(
              eq(event.tenantId, postingExceptions.tenantId),
              eq(event.organizationId, postingExceptions.organizationId),
              eq(event.id, postingExceptions.postingEventId),
            ),
          )
          .where(
            and(
              scoped(scope).where(postingExceptions),
              eq(postingExceptions.generation, books.generation),
              eq(postingExceptions.status, 'open'),
              gte(this.poster.eventDateSql(scope), period.startDate),
              lte(this.poster.eventDateSql(scope), period.endDate),
            ),
          );
        const n = row?.total ?? 0;
        return {
          ok: n === 0,
          blockers: n,
          detail: `${n} open posting exceptions`,
          link: '/accounting/exceptions',
        };
      },
    });
    this.registerLedgerCheck(
      'ar_tie_out',
      'T3',
      'Receivables agree with the ledger',
      'Receivables differ by NPR',
    );
    this.registerLedgerCheck(
      'ap_tie_out',
      'T5',
      'Payables agree with the ledger',
      'Payables differ by NPR',
    );
  }

  private registerLedgerCheck(
    key: 'ar_tie_out' | 'ap_tie_out',
    tieOutKey: 'T3' | 'T5',
    passed: string,
    failed: string,
  ): void {
    this.registry.register({
      key,
      run: async (tx, scope, period) => {
        const check = this.tieOuts.get(tieOutKey);
        if (!check) return { ok: false, blockers: 1, detail: 'The tie-out is not available' };
        const result = await check.run(tx, scope, period.endDate);
        const difference = parseMoney(result.left).minus(parseMoney(result.right));
        const ok = difference.isZero() || result.explainedBy !== null;
        return {
          ok,
          blockers: ok ? 0 : 1,
          detail: ok ? passed : `${failed} ${moneyToString(difference)}`,
          link: '/accounting/books',
        };
      },
    });
  }
}
