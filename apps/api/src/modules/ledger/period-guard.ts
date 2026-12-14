// The period check of recordPosting (P7 unit F01). F05 added the FOR SHARE row lock and the soft-closed exception;
// R-16 refuses an uncovered date once the entity has a period.
import { fiscalPeriods, glBooks } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, lte } from 'drizzle-orm';

import { can } from '../../platform/authz/can';
import type { Actor, DbTransaction, TxScope } from '../../platform/db/tx';
import { currentPrincipal } from '../../platform/tenancy/request-context';
import { LedgerError } from './ledger-error';

export interface PeriodDecision {
  /** The date to store; differs from the input only when the policy moved it. */
  accountingDate: string;
  /** null: the entity has no period at all, or an opening entry is dated the day before the books start (R-18). */
  periodId: string | null;
  periodName: string | null;
  moved: boolean;
}

export interface PeriodGuardOptions {
  /**
   * R-18: the entry is an opening entry (an opening item of F33, or a manual journal of kind `opening`). Only such an
   * entry may carry the day before the books start date when no period covers it. Left out: false.
   */
  opening?: boolean;
}

function dayBefore(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

@Injectable()
export class PeriodGuard {
  async resolve(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    accountingDate: string,
    options: PeriodGuardOptions = {},
  ): Promise<PeriodDecision> {
    const entityPeriods = and(
      eq(fiscalPeriods.tenantId, scope.tenantId),
      eq(fiscalPeriods.organizationId, scope.organizationId),
    );
    const entityBooks = and(
      eq(glBooks.tenantId, scope.tenantId),
      eq(glBooks.organizationId, scope.organizationId),
    );
    const [covering] = await tx
      .select({ id: fiscalPeriods.id, name: fiscalPeriods.name, status: fiscalPeriods.status })
      .from(fiscalPeriods)
      .where(
        and(
          entityPeriods,
          lte(fiscalPeriods.startDate, accountingDate),
          gte(fiscalPeriods.endDate, accountingDate),
        ),
      )
      .limit(1)
      .for('share');

    if (!covering) {
      const none = { accountingDate, periodId: null, periodName: null, moved: false };
      const [any] = await tx
        .select({ id: fiscalPeriods.id })
        .from(fiscalPeriods)
        .where(entityPeriods)
        .limit(1);
      if (!any) return none;
      if (options.opening === true) {
        const [books] = await tx
          .select({ booksStartDate: glBooks.booksStartDate })
          .from(glBooks)
          .where(entityBooks);
        if (books?.booksStartDate != null && accountingDate === dayBefore(books.booksStartDate)) {
          return none;
        }
      }
      throw new LedgerError('period_not_set_up', `No accounting period covers ${accountingDate}`, {
        accountingDate,
      });
    }

    if (covering.status === 'open') {
      return { accountingDate, periodId: covering.id, periodName: covering.name, moved: false };
    }
    if (covering.status === 'soft_closed' && this.maySoftClosed(actor, scope)) {
      return { accountingDate, periodId: covering.id, periodName: covering.name, moved: false };
    }

    const [books] = await tx
      .select({ lateDatePolicy: glBooks.lateDatePolicy })
      .from(glBooks)
      .where(entityBooks);
    const closed = new LedgerError('PERIOD_CLOSED', `${covering.name} is closed`, {
      periodName: covering.name,
      accountingDate,
    });
    if ((books?.lateDatePolicy ?? 'first_open_period') === 'refuse') throw closed;

    const [firstOpen] = await tx
      .select({
        id: fiscalPeriods.id,
        name: fiscalPeriods.name,
        startDate: fiscalPeriods.startDate,
      })
      .from(fiscalPeriods)
      .where(and(entityPeriods, eq(fiscalPeriods.status, 'open')))
      .orderBy(asc(fiscalPeriods.startDate))
      .limit(1)
      .for('share');
    if (!firstOpen) throw closed;
    return {
      accountingDate: firstOpen.startDate,
      periodId: firstOpen.id,
      periodName: firstOpen.name,
      moved: true,
    };
  }

  /** True when the acting person may post into a soft-closed period. A system actor never may. */
  private maySoftClosed(actor: Actor, scope: TxScope): boolean {
    if (actor.kind !== 'user') return false;
    const principal = currentPrincipal();
    if (
      principal === undefined ||
      principal.userId !== actor.id ||
      principal.organizationId !== scope.organizationId
    ) {
      return false;
    }
    return can(principal, 'gl.period.post_soft_closed').allowed;
  }
}
