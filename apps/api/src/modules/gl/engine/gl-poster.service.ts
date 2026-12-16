// The poster (P7 unit F06): turns one posting event into one journal of the current generation, or one posting
// exception and a bell notice to Finance. The money command that wrote the event is never affected: the poster runs
// later, in its own transaction, in the worker.
import {
  AS_BUILT_POSTING_EVENT_TYPES,
  OPENING_JOURNAL_EVENT_TYPE,
  POSTING_EVENT_TYPES,
  type PostingEventV2,
  PostingEventV2Schema,
  type PostingExceptionCode,
  dayBefore,
  postsAsOpening,
  postingEventType,
  YEAR_CLOSE_EVENT_TYPES,
} from '@bos/contracts';
import {
  fiscalPeriods,
  journalLines,
  journals,
  postingEvents,
  postingExceptions,
  postingRuns,
  scoped,
} from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, eq, gte, lte, type SQL, sql } from 'drizzle-orm';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { type DbTransaction, systemActor, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import type { PostingEventRow } from '../../ledger/ledger.service';
import { lockBooks } from './books-lock';
import { booksStartFilter, manualJournalKind } from './books-start-filter';
import { GL_POST_ACTOR_JOB } from './gl-post.constants';
import { type BooksView, JournalBuilder, readBooks } from './journal-builder';
import { PostingGateRegistry } from './posting-gate.registry';
import { PostingLoaderRegistry } from './posting-loader.registry';
import { exceptionReason } from './rule-evaluator';

@Injectable()
export class GlPosterService {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly builder: JournalBuilder,
    private readonly loaders: PostingLoaderRegistry,
    private readonly gates: PostingGateRegistry,
    private readonly numbering: NumberingService,
    private readonly notify: NotifyService,
  ) {}

  async postOne(
    scope: TxScope,
    postingEventId: string,
  ): Promise<'posted' | 'exception' | 'skipped'> {
    const actor = systemActor(GL_POST_ACTOR_JOB);
    try {
      // Default (eager) options: the tenant audit chain lock comes before every row lock below (R-77 amendment).
      return await this.tenants.runInTenant(scope, actor, (tx) =>
        this.postInTx(tx, scope, postingEventId),
      );
    } catch (error) {
      // A database rule refused the journal's rows and the posting rolled back. Record why in a new transaction, so
      // the event becomes one exception instead of failing again on every sweep (lead ruling on F06 Q2). Any other
      // failure, a deferred J1 check at commit included, stays a worker error: it means the engine is wrong.
      if (!(error instanceof JournalRefused)) throw error;
      return this.tenants.runInTenant(scope, actor, (tx) =>
        this.refusedInTx(tx, scope, postingEventId, error),
      );
    }
  }

  /**
   * The business date of an event as SQL over the alias `pe`: the same date the loader's `load` returns, so the
   * sweep's filters, order and counts agree with the poster. Runs in the caller's transaction.
   */
  eventDateSql(scope: TxScope): SQL {
    return this.loaders.accountingDateSql(scope);
  }

  /**
   * Events of the entity with no journal in the current generation and no open gate. Used by F08 and F21. Runs in
   * the caller's transaction.
   */
  async unpostedCount(
    tx: DbTransaction,
    scope: TxScope,
    range?: { from: string; to: string },
  ): Promise<number> {
    const books = await readBooks(tx, scope);
    const groups = await tx.execute<{ event: string; n: number }>(sql`
      SELECT pe.event, count(*)::int AS n FROM app.posting_events pe
      WHERE ${this.unpostedWhere(scope, books, range)}
      GROUP BY pe.event`);
    let total = 0;
    for (const { event, n } of groups.rows) {
      const owner = postingEventType(event)?.owner;
      const gate = owner ? this.gates.gateFor(owner) : undefined;
      if (gate === undefined) {
        total += n;
        continue;
      }
      const from = await gate.postsFrom(tx, scope);
      if (from === null) continue;
      const gated = await tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM app.posting_events pe
        WHERE ${this.unpostedWhere(scope, books, range)} AND pe.event = ${event} AND ${this.eventDateSql(scope)} >= ${from}`);
      total += gated.rows[0]?.n ?? 0;
    }
    return total;
  }

  /**
   * The events postOne would skip without a trace: an as-built event with no loader, and an event its owner's gate
   * holds back. The sweep leaves them out before it takes its batch, so they never fill the batch ahead of postable
   * events. Runs in the caller's transaction.
   */
  async postableFilter(tx: DbTransaction, scope: TxScope): Promise<SQL> {
    const loaded = AS_BUILT_POSTING_EVENT_TYPES.filter(
      (t) => this.loaders.loaderFor(t) !== undefined,
    );
    const parts: SQL[] = [
      loaded.length === 0
        ? sql`pe.schema_version = 2`
        : sql`(pe.schema_version = 2 OR pe.event IN (${sql.join(
            loaded.map((t) => sql`${t}`),
            sql`, `,
          )}))`,
    ];
    for (const owner of POSTING_OWNERS) {
      const gate = this.gates.gateFor(owner);
      if (gate === undefined) continue;
      const types = POSTING_EVENT_TYPES.filter((t) => t.owner === owner).map(
        (t) => sql`${t.eventType}`,
      );
      if (types.length === 0) continue;
      const from = await gate.postsFrom(tx, scope);
      const held = from === null ? sql`true` : sql`${this.eventDateSql(scope)} < ${from}`;
      parts.push(sql`NOT (pe.event IN (${sql.join(types, sql`, `)}) AND ${held})`);
    }
    return sql.join(parts, sql` AND `);
  }

  /** Scope, no journal and no ignored exception in the generation, on or after the books start, in the range. */
  unpostedWhere(scope: TxScope, books: BooksView, range?: { from: string; to: string }): SQL {
    return sql`pe.tenant_id = ${scope.tenantId} AND pe.organization_id = ${scope.organizationId}
      AND NOT EXISTS (SELECT 1 FROM app.journals j WHERE j.tenant_id = pe.tenant_id
        AND j.organization_id = pe.organization_id AND j.posting_event_id = pe.id AND j.generation = ${books.generation})
      AND NOT EXISTS (SELECT 1 FROM app.posting_exceptions x WHERE x.tenant_id = pe.tenant_id
        AND x.organization_id = pe.organization_id AND x.posting_event_id = pe.id
        AND x.generation = ${books.generation} AND x.status = 'ignored_with_reason')
      AND ${booksStartFilter(
        {
          event: sql`pe.event`,
          sourceId: sql`pe.source_id`,
          tenantId: sql`pe.tenant_id`,
          organizationId: sql`pe.organization_id`,
        },
        this.eventDateSql(scope),
        books.booksStartDate,
      )}
      ${range ? sql`AND ${this.eventDateSql(scope)} BETWEEN ${range.from}::date AND ${range.to}::date` : sql``}`;
  }

  private async postInTx(
    tx: DbTransaction,
    scope: TxScope,
    postingEventId: string,
  ): Promise<'posted' | 'exception' | 'skipped'> {
    await lockBooks(tx, scope, 'share');
    const [runningRun] = await tx
      .select({ id: postingRuns.id })
      .from(postingRuns)
      .where(
        and(
          eq(postingRuns.tenantId, scope.tenantId),
          eq(postingRuns.organizationId, scope.organizationId),
          eq(postingRuns.status, 'running'),
        ),
      )
      .limit(1);
    if (runningRun !== undefined) return 'skipped';

    const books = await readBooks(tx, scope);
    if (books.state === 'setup' || books.generation === 0) return 'skipped';

    const [row] = await tx
      .select()
      .from(postingEvents)
      .where(scoped(scope).where(postingEvents, eq(postingEvents.id, postingEventId)));
    if (row === undefined) return 'skipped';

    return this.postIntoGeneration(tx, scope, books, row, {
      numbered: books.state === 'live',
      notify: true,
    });
  }

  /**
   * Posts one event into books.generation (which may be a generation reports do not read yet). The caller holds the
   * books row lock (share or exclusive). numbered: issue a JV number (live posting and the go-live run).
   * notify: tell Finance about a new exception (false inside a run; the run reports its count).
   */
  async postIntoGeneration(
    tx: DbTransaction,
    scope: TxScope,
    books: BooksView,
    row: PostingEventRow,
    options: { numbered: boolean; notify: boolean },
  ): Promise<'posted' | 'exception' | 'skipped'> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${'gl-post:' + row.id}, 0))`,
    );

    const [posted] = await tx
      .select({ id: journals.id })
      .from(journals)
      .where(
        scoped(scope).where(
          journals,
          and(eq(journals.postingEventId, row.id), eq(journals.generation, books.generation)),
        ),
      )
      .limit(1);
    if (posted !== undefined) return 'skipped';

    const [ignored] = await tx
      .select({ id: postingExceptions.id })
      .from(postingExceptions)
      .where(
        scoped(scope).where(
          postingExceptions,
          and(
            eq(postingExceptions.postingEventId, row.id),
            eq(postingExceptions.generation, books.generation),
            eq(postingExceptions.status, 'ignored_with_reason'),
          ),
        ),
      )
      .limit(1);
    if (ignored !== undefined) return 'skipped';
    // Taken under the event lock, so a refusal knows whether another poster rewrote the exception since.
    const attemptedAt = new Date();
    const seen = await this.openException(tx, scope, row.id, books.generation);

    let event: PostingEventV2;
    if (row.schemaVersion === 2) {
      event = PostingEventV2Schema.parse(row.payload);
    } else {
      const loader = this.loaders.loaderFor(row.event);
      if (loader === undefined) return 'skipped';
      const loaded = await loader.load(tx, scope, row);
      if (loaded === null) {
        return this.exception(
          tx,
          scope,
          row,
          books.generation,
          null,
          'SOURCE_MISSING',
          {
            eventType: row.event,
          },
          options.notify,
        );
      }
      event = loaded;
    }

    const accountingDate = row.accountingDate ?? event.accountingDate;
    if (books.booksStartDate !== null && accountingDate < books.booksStartDate) {
      const kind =
        event.eventType === OPENING_JOURNAL_EVENT_TYPE &&
        accountingDate === dayBefore(books.booksStartDate)
          ? await manualJournalKind(tx, scope, event.sourceId)
          : null;
      if (!postsAsOpening(event.eventType, accountingDate, books.booksStartDate, kind))
        return 'skipped';
    }

    const owner = postingEventType(event.eventType)?.owner;
    const gate = owner ? this.gates.gateFor(owner) : undefined;
    if (gate !== undefined) {
      const from = await gate.postsFrom(tx, scope);
      if (from === null || accountingDate < from) return 'skipped';
    }

    const built = await this.builder.build(tx, scope, books, row, event, accountingDate);
    if ('nothingToPost' in built) {
      const ignored = {
        code: 'NO_RULE' as const,
        detail: { eventType: event.eventType, nothingToPost: 'true' },
        status: 'ignored_with_reason' as const,
        reason: 'Nothing to post: this event moves no ledger amount',
        resolvedAt: new Date(),
      };
      // An earlier attempt may have left an open exception; it becomes the ignored row, so none stays open.
      const [closed] = await tx
        .update(postingExceptions)
        .set({ ...ignored, updatedAt: new Date() })
        .where(
          scoped(scope).where(
            postingExceptions,
            and(
              eq(postingExceptions.postingEventId, row.id),
              eq(postingExceptions.generation, books.generation),
              eq(postingExceptions.status, 'open'),
            ),
          ),
        )
        .returning({ id: postingExceptions.id });
      if (closed === undefined) {
        await tx
          .insert(postingExceptions)
          .values({ ...scope, postingEventId: row.id, generation: books.generation, ...ignored });
      }
      return 'skipped';
    }
    if (!built.ok) {
      return this.exception(
        tx,
        scope,
        row,
        books.generation,
        event,
        built.code,
        built.detail,
        options.notify,
      );
    }

    // The covering period, share-locked so a close waits for this posting (the books row is already locked).
    const [period] = await tx
      .select({ id: fiscalPeriods.id, name: fiscalPeriods.name, status: fiscalPeriods.status })
      .from(fiscalPeriods)
      .where(
        scoped(scope).where(
          fiscalPeriods,
          and(
            lte(fiscalPeriods.startDate, accountingDate),
            gte(fiscalPeriods.endDate, accountingDate),
          ),
        ),
      )
      .limit(1)
      .for('share');
    const yearEnd = (YEAR_CLOSE_EVENT_TYPES as readonly string[]).includes(event.eventType);
    if (
      period !== undefined &&
      (period.status === 'soft_closed' || (period.status === 'hard_closed' && !yearEnd))
    ) {
      return this.exception(
        tx,
        scope,
        row,
        books.generation,
        event,
        'PERIOD_CLOSED',
        {
          eventType: event.eventType,
          periodName: period.name,
          accountingDate,
        },
        options.notify,
      );
    }
    if (period === undefined) {
      // R-16, R3B-A08: without any period the entity posts with none; once it has one, an uncovered date is refused,
      // except the opening date before the books start (R-18), which only F33's path brings here.
      const [anyPeriod] = await tx
        .select({ id: fiscalPeriods.id })
        .from(fiscalPeriods)
        .where(scoped(scope).where(fiscalPeriods))
        .limit(1);
      const opening = books.booksStartDate !== null && accountingDate < books.booksStartDate;
      if (anyPeriod !== undefined && !opening) {
        return this.exception(
          tx,
          scope,
          row,
          books.generation,
          event,
          'PERIOD_NOT_SET_UP',
          {
            eventType: event.eventType,
            accountingDate,
          },
          options.notify,
        );
      }
    }

    // The number series is the last row lock (lock-order.ts); never taken on an exception path.
    const n = options.numbered
      ? await this.numbering.issue(tx, 'JV', new Date(`${accountingDate}T00:00:00+05:45`))
      : null;

    try {
      const [journal] = await tx
        .insert(journals)
        .values({
          ...scope,
          generation: books.generation,
          postingEventId: row.id,
          revision: 1,
          number: n?.number ?? null,
          seq: n?.seq ?? null,
          fiscalYear: n?.fiscalYear ?? null,
          fiscalPeriodId: period?.id ?? null,
          accountingDate,
          documentDate: event.documentDate,
          journalType: yearEnd ? 'closing' : built.journalType,
          reversesJournalId: yearEnd ? null : built.reversesJournalId,
          ruleSetId: built.ruleSetId,
          sourceType: row.sourceType,
          sourceId: row.sourceId,
          sourceNumber: event.documentNumber ?? null,
          memo: null,
          totalNpr: built.totalNpr,
          postedBy: null,
        })
        .returning({ id: journals.id });
      if (journal === undefined)
        throw new Error(`journal for posting event ${row.id} was not written`);

      await tx.insert(journalLines).values(
        built.lines.map((line, i) => ({
          ...scope,
          journalId: journal.id,
          lineNo: i + 1,
          glAccountId: line.glAccountId,
          debitNpr: line.side === 'debit' ? line.amountNpr : '0',
          creditNpr: line.side === 'credit' ? line.amountNpr : '0',
          currency: line.currency ?? event.currency,
          amount: line.amount,
          fxRate: line.fxRate ?? event.fxRate,
          componentKey: line.componentKey,
          accountingDate,
          generation: books.generation,
          ...line.dims,
          memo: line.memo,
        })),
      );
      if (event.eventType === 'finance.year.closed') {
        await tx.execute(sql`UPDATE app.fiscal_years SET closing_journal_id = ${journal.id}, updated_at = now()
          WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
            AND id = (SELECT c.fiscal_year_id FROM app.fiscal_year_closes c
              WHERE c.tenant_id = ${scope.tenantId} AND c.organization_id = ${scope.organizationId}
                AND c.id = ${row.sourceId} AND c.reopened_at IS NULL)`);
      }
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal === undefined) throw error;
      throw new JournalRefused(refusal, books.generation, attemptedAt, seen);
    }

    await tx
      .update(postingExceptions)
      .set({ status: 'resolved', resolvedAt: new Date(), updatedAt: new Date() })
      .where(
        scoped(scope).where(
          postingExceptions,
          and(
            eq(postingExceptions.postingEventId, row.id),
            eq(postingExceptions.generation, books.generation),
            eq(postingExceptions.status, 'open'),
          ),
        ),
      );
    return 'posted';
  }

  /** One open exception per event and generation; a repeat counts the attempt and sends no second notice. */
  /** The refusal's exception, in postOne's lock order; skipped if the event got its journal meanwhile. */
  private async refusedInTx(
    tx: DbTransaction,
    scope: TxScope,
    postingEventId: string,
    refused: JournalRefused,
  ): Promise<'exception' | 'skipped'> {
    await lockBooks(tx, scope, 'share');
    const books = await readBooks(tx, scope);
    // A rebuild moved the generation since the attempt: the next sweep tries the event afresh.
    if (books.generation !== refused.generation) return 'skipped';
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${'gl-post:' + postingEventId}, 0))`,
    );
    const [row] = await tx
      .select()
      .from(postingEvents)
      .where(scoped(scope).where(postingEvents, eq(postingEvents.id, postingEventId)));
    if (row === undefined) return 'skipped';
    const [posted] = await tx
      .select({ id: journals.id })
      .from(journals)
      .where(
        scoped(scope).where(
          journals,
          and(eq(journals.postingEventId, row.id), eq(journals.generation, books.generation)),
        ),
      )
      .limit(1);
    if (posted !== undefined) return 'skipped';
    const [ignored] = await tx
      .select({ id: postingExceptions.id })
      .from(postingExceptions)
      .where(
        scoped(scope).where(
          postingExceptions,
          and(
            eq(postingExceptions.postingEventId, row.id),
            eq(postingExceptions.generation, books.generation),
            eq(postingExceptions.status, 'ignored_with_reason'),
          ),
        ),
      )
      .limit(1);
    if (ignored !== undefined) return 'skipped';
    // Another poster wrote the exception between this attempt's rollback and now: its diagnosis is newer, keep it.
    const open = await this.openException(tx, scope, row.id, books.generation);
    if (open !== undefined && !sameException(open, refused.seen)) return 'exception';
    const event = row.schemaVersion === 2 ? PostingEventV2Schema.parse(row.payload) : null;
    return this.exception(
      tx,
      scope,
      row,
      books.generation,
      event,
      'POSTING_REFUSED_BY_DATABASE',
      refused.refusal,
      true,
      // Dated at the attempt, so a rule or account change made since still makes the sweep retry the event.
      refused.attemptedAt,
    );
  }

  private async openException(
    tx: DbTransaction,
    scope: TxScope,
    postingEventId: string,
    generation: number,
  ): Promise<SeenException | undefined> {
    const [open] = await tx
      .select({
        id: postingExceptions.id,
        attempts: postingExceptions.attempts,
        updatedAt: postingExceptions.updatedAt,
      })
      .from(postingExceptions)
      .where(
        scoped(scope).where(
          postingExceptions,
          and(
            eq(postingExceptions.postingEventId, postingEventId),
            eq(postingExceptions.generation, generation),
            eq(postingExceptions.status, 'open'),
          ),
        ),
      )
      .limit(1);
    return open;
  }

  private async exception(
    tx: DbTransaction,
    scope: TxScope,
    row: PostingEventRow,
    generation: number,
    event: PostingEventV2 | null,
    code: PostingExceptionCode,
    detail: Record<string, string>,
    notify = true,
    at: Date = new Date(),
  ): Promise<'exception'> {
    const [open] = await tx
      .update(postingExceptions)
      .set({
        code,
        detail,
        attempts: sql`${postingExceptions.attempts} + 1`,
        updatedAt: at,
      })
      .where(
        scoped(scope).where(
          postingExceptions,
          and(
            eq(postingExceptions.postingEventId, row.id),
            eq(postingExceptions.generation, generation),
            eq(postingExceptions.status, 'open'),
          ),
        ),
      )
      .returning({ id: postingExceptions.id });
    if (open !== undefined) return 'exception';

    const [created] = await tx
      .insert(postingExceptions)
      .values({ ...scope, postingEventId: row.id, generation, code, detail, updatedAt: at })
      .returning({ id: postingExceptions.id });
    if (created === undefined)
      throw new Error(`exception for posting event ${row.id} was not written`);
    if (notify) {
      await this.notify.notifyRole(tx, 'finance', {
        title: 'A document could not be posted',
        body: `${event?.documentNumber ?? row.sourceType}: ${exceptionReason(code, detail)}`,
        link: '/accounting/exceptions',
        dedupeKey: `gl.exception:${created.id}`,
      });
    }
    return 'exception';
  }
}

const POSTING_OWNERS = ['finance', 'supply', 'people', 'commercial'] as const;

/** A database refusal of the journal's rows, thrown out of the posting transaction so postOne records it. */
class JournalRefused extends Error {
  constructor(
    readonly refusal: Record<string, string>,
    readonly generation: number,
    readonly attemptedAt: Date,
    /** The open exception this attempt saw under the event lock, if any. */
    readonly seen: SeenException | undefined,
  ) {
    super(`journal refused by the database: ${refusal.constraint ?? refusal.sqlState ?? ''}`);
  }
}

/** Foreign key, numeric out of range, check: the database rules a journal can break that retrying won't fix. */
const REFUSAL_STATES: ReadonlySet<string> = new Set(['23503', '22003', '23514']);

/** `{ sqlState, constraint? }` of a database refusal, also when drizzle wraps the pg error; otherwise undefined. */
function refusalOf(error: unknown): Record<string, string> | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string') {
      if (!REFUSAL_STATES.has(code)) return undefined;
      return typeof constraint === 'string' ? { sqlState: code, constraint } : { sqlState: code };
    }
    current = cause;
  }
  return undefined;
}

interface SeenException {
  id: string;
  attempts: number;
  updatedAt: Date;
}

function sameException(open: SeenException, seen: SeenException | undefined): boolean {
  return (
    seen !== undefined &&
    open.id === seen.id &&
    open.attempts === seen.attempts &&
    open.updatedAt.getTime() === seen.updatedAt.getTime()
  );
}
