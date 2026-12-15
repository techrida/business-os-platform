import type { OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { Dec, moneyToString } from '@bos/money-rules';
import {
  glAccountRoles,
  glAccounts,
  journalLines,
  journals,
  openItemBalances,
  paymentRequests,
  postingEvents,
  scoped,
  vendorBills,
} from '@bos/db';
import { postingEventType } from '@bos/contracts';
import { and, count, eq, gte, inArray, lte, sql } from 'drizzle-orm';

import { billStatusAfter, requestStatusAfter } from '../../payouts/payout.rules';
import { GlPosterService } from '../engine/gl-poster.service';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { TieOutRegistry, type TieOutCheck } from '../engine/tie-out.registry';
import { readBooks } from '../engine/journal-builder';
import { booksStartFilter } from '../engine/books-start-filter';

export const BOOKS_TIE_OUT_LABELS = {
  T1: 'Coverage',
  T10: 'Document status',
  T12: 'Hygiene',
} as const;

@Injectable()
export class BooksTieOuts implements OnModuleInit {
  constructor(
    private readonly registry: TieOutRegistry,
    private readonly poster: GlPosterService,
    private readonly gates: PostingGateRegistry,
  ) {}

  onModuleInit(): void {
    for (const check of this.checks()) this.registry.register(check);
  }

  checks(): TieOutCheck[] {
    return [this.coverage(), this.documentStatus(), this.hygiene()];
  }

  private coverage(): TieOutCheck {
    return {
      key: 'T1',
      label: BOOKS_TIE_OUT_LABELS.T1,
      run: async (tx, scope, asOf) => {
        const books = await readBooks(tx, scope);
        const day = sql<string>`coalesce(${postingEvents.accountingDate}, (${postingEvents.createdAt} AT TIME ZONE 'Asia/Kathmandu')::date)`;
        const isCovered = sql`(
          EXISTS (
            SELECT 1 FROM app.journals j
             WHERE j.tenant_id = ${postingEvents.tenantId}
               AND j.organization_id = ${postingEvents.organizationId}
               AND j.posting_event_id = ${postingEvents.id}
               AND j.generation = ${books.generation}
          ) OR EXISTS (
            SELECT 1 FROM app.posting_exceptions x
             WHERE x.tenant_id = ${postingEvents.tenantId}
               AND x.organization_id = ${postingEvents.organizationId}
               AND x.posting_event_id = ${postingEvents.id}
               AND x.generation = ${books.generation}
               AND x.status IN ('open', 'ignored_with_reason')
          )
        )`;
        const rows = await tx
          .select({
            event: postingEvents.event,
            day,
            total: count(postingEvents.id),
            covered: sql<number>`count(*) FILTER (WHERE ${isCovered})::int`,
          })
          .from(postingEvents)
          .where(
            and(
              scoped(scope).where(postingEvents),
              lte(day, asOf),
              booksStartFilter(
                {
                  event: postingEvents.event,
                  sourceId: postingEvents.sourceId,
                  tenantId: postingEvents.tenantId,
                  organizationId: postingEvents.organizationId,
                },
                day,
                books.booksStartDate,
              ),
            ),
          )
          .groupBy(postingEvents.event, day)
          .orderBy(day, postingEvents.event);

        const gateDates = new Map<string, string | null>();
        let total = 0;
        let covered = 0;
        for (const row of rows) {
          const type = postingEventType(row.event);
          if (type !== undefined) {
            const gate = this.gates.gateFor(type.owner);
            if (gate !== undefined) {
              let from = gateDates.get(type.owner);
              if (!gateDates.has(type.owner)) {
                from = await gate.postsFrom(tx, scope);
                gateDates.set(type.owner, from);
              }
              if (from === null || (from !== undefined && row.day < from)) continue;
            }
          }
          total += row.total;
          covered += row.covered;
        }
        return {
          left: moneyToString(new Dec(total)),
          right: moneyToString(new Dec(covered)),
          explainedBy: null,
        };
      },
    };
  }

  private documentStatus(): TieOutCheck {
    return {
      key: 'T10',
      label: BOOKS_TIE_OUT_LABELS.T10,
      run: async (tx, scope) => {
        const bills = await tx
          .select({
            status: vendorBills.status,
            payableTotal: vendorBills.payableTotal,
            openAmount: openItemBalances.openAmount,
          })
          .from(vendorBills)
          .leftJoin(
            openItemBalances,
            and(
              eq(openItemBalances.tenantId, vendorBills.tenantId),
              eq(openItemBalances.organizationId, vendorBills.organizationId),
              eq(openItemBalances.sourceType, sql`'vendor_bill'`),
              eq(openItemBalances.sourceId, vendorBills.id),
            ),
          )
          .where(
            and(
              scoped(scope).where(vendorBills),
              eq(vendorBills.kind, 'bill'),
              inArray(vendorBills.status, ['approved', 'partially_paid', 'paid']),
            ),
          );
        let wrong = 0;
        for (const bill of bills) {
          const expected = billStatusAfter({
            payableTotal: bill.payableTotal,
            open: bill.openAmount ?? bill.payableTotal,
          });
          if (bill.status !== expected) wrong += 1;
        }

        const requests = await tx
          .select({
            status: paymentRequests.status,
            totalAmount: paymentRequests.totalAmount,
            closedShortAmount: paymentRequests.closedShortAmount,
            confirmedPaid: sql<string>`COALESCE((
              SELECT sum(p.amount)::text FROM app.payouts p
               WHERE p.tenant_id = ${paymentRequests.tenantId}
                 AND p.organization_id = ${paymentRequests.organizationId}
                 AND p.payment_request_id = ${paymentRequests.id}
                 AND p.status = 'confirmed'
            ), '0')`,
          })
          .from(paymentRequests)
          .where(
            and(
              scoped(scope).where(paymentRequests),
              inArray(paymentRequests.status, ['approved', 'partially_paid', 'paid']),
            ),
          );
        for (const request of requests) {
          const expected = requestStatusAfter({
            totalAmount: request.totalAmount,
            confirmedPaid: request.confirmedPaid,
            closedShortAmount: request.closedShortAmount,
          });
          if (request.status !== expected) wrong += 1;
        }

        return { left: moneyToString(new Dec(wrong)), right: '0.00', explainedBy: null };
      },
    };
  }

  private hygiene(): TieOutCheck {
    return {
      key: 'T12',
      label: BOOKS_TIE_OUT_LABELS.T12,
      run: async (tx, scope, asOf) => {
        const books = await readBooks(tx, scope);
        const roundingRoles = await tx
          .select({ accountId: glAccountRoles.glAccountId })
          .from(glAccountRoles)
          .where(and(scoped(scope).where(glAccountRoles), eq(glAccountRoles.roleKey, 'rounding')));
        const roundingAccountIds = roundingRoles.map((row) => row.accountId);
        const [roundingRow] = await tx
          .select({
            amount: sql<string>`COALESCE(sum(${journalLines.debitNpr} - ${journalLines.creditNpr}), 0)::text`,
          })
          .from(journalLines)
          .where(
            and(
              scoped(scope).where(journalLines),
              eq(journalLines.generation, books.generation),
              lte(journalLines.accountingDate, asOf),
              inArray(journalLines.glAccountId, roundingAccountIds),
            ),
          );
        const [journalRow] = await tx
          .select({ total: count(journals.id) })
          .from(journals)
          .where(
            and(
              scoped(scope).where(journals),
              eq(journals.generation, books.generation),
              lte(journals.accountingDate, asOf),
            ),
          );
        const rounding = new Dec(roundingRow?.amount ?? '0');
        const tolerance = new Dec(books.toleranceNpr).times(journalRow?.total ?? 0);
        const excessRounding = Dec.max(rounding.abs().minus(tolerance), new Dec(0));

        const accountTotals = await tx
          .select({
            isExample: glAccounts.isExample,
            exampleBalance: sql<string>`COALESCE(sum(${journalLines.debitNpr} - ${journalLines.creditNpr}), 0)::text`,
            retiredAmount: sql<string>`COALESCE(sum(${journalLines.debitNpr} + ${journalLines.creditNpr}) FILTER (
              WHERE ${glAccounts.effectiveTo} IS NOT NULL
                AND ${journalLines.accountingDate} >= ${glAccounts.effectiveTo}
            ), 0)::text`,
          })
          .from(journalLines)
          .innerJoin(
            glAccounts,
            and(
              eq(glAccounts.tenantId, journalLines.tenantId),
              eq(glAccounts.organizationId, journalLines.organizationId),
              eq(glAccounts.id, journalLines.glAccountId),
            ),
          )
          .where(
            and(
              scoped(scope).where(journalLines),
              eq(journalLines.generation, books.generation),
              lte(journalLines.accountingDate, asOf),
            ),
          )
          .groupBy(glAccounts.id, glAccounts.isExample, glAccounts.effectiveTo);
        const example = accountTotals
          .filter((row) => row.isExample)
          .reduce((sum, row) => sum.plus(new Dec(row.exampleBalance).abs()), new Dec(0));
        const retired = accountTotals.reduce(
          (sum, row) => sum.plus(new Dec(row.retiredAmount)),
          new Dec(0),
        );
        return {
          left: moneyToString(excessRounding.plus(example).plus(retired)),
          right: '0.00',
          explainedBy: null,
        };
      },
    };
  }
}
