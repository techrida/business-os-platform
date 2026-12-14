import { TieOutDtoSchema } from '@bos/contracts';
import type {
  GlBooksDto,
  OpenBooksBody,
  PostingRunDetailDto,
  PostingRunDto,
  PostingRunQuery,
  TieOutDto,
  TieOutQuery,
  UpdateGlBooksBody,
  VersionBody,
} from '@bos/contracts';
import { GL_ACCOUNT_ROLES } from '@bos/contracts';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, count, desc, eq } from 'drizzle-orm';
import { kathmanduDay } from '../../invoices/invoice-support';
import {
  fiscalPeriods,
  glAccountRoles,
  glBooks,
  postingExceptions,
  postingRuns,
  postingRuleSets,
  scoped,
} from '@bos/db';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { withIdempotency } from '../../../platform/db/idempotency';
import { GlPosterService } from '../engine/gl-poster.service';
import { readBooks } from '../engine/journal-builder';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlTieOutService } from './gl-tie-out.service';
import { GlRebuildService } from './gl-rebuild.service';
import { GlBooksCaller } from './gl-books.caller';
import { openRefusal } from './open-refusal';
import { glBooksDto, nextGeneration, postingRunDto } from './gl-books.rules';
import { GlBooksError } from './gl-books.errors';

export { GL_BOOKS_ERROR_CODES, GlBooksError } from './gl-books.errors';

@Injectable()
export class GlBooksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlBooksCaller,
    private readonly audit: AuditService,
    private readonly poster: GlPosterService,
    private readonly rebuild: GlRebuildService,
    private readonly examples: ExampleConfigRegistry,
    private readonly tieOuts: GlTieOutService,
  ) {}

  get(): Promise<GlBooksDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.dto(tx, scope), READ_ONLY);
  }

  update(body: UpdateGlBooksBody, key: string): Promise<GlBooksDto> {
    return this.command('gl_books.update', key, body, 200, async (tx, scope, _actor) => {
      const row = await this.lockBooksRow(tx, scope);
      this.assertVersion(row.version, body.expectedVersion);
      if (
        body.booksStartDate !== undefined &&
        body.booksStartDate !== row.booksStartDate &&
        row.state === 'live'
      ) {
        throw new GlBooksError('books_live', 'The books are open, so the start date cannot change');
      }

      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const patch: Partial<typeof glBooks.$inferInsert> = {};
      if (body.booksStartDate !== undefined) {
        before.booksStartDate = row.booksStartDate;
        after.booksStartDate = body.booksStartDate;
        patch.booksStartDate = body.booksStartDate;
      }
      if (body.roundingToleranceNpr !== undefined) {
        before.roundingToleranceNpr = row.roundingToleranceNpr;
        after.roundingToleranceNpr = body.roundingToleranceNpr;
        patch.roundingToleranceNpr = body.roundingToleranceNpr;
      }
      await tx
        .update(glBooks)
        .set({ ...patch, version: row.version + 1, updatedAt: new Date() })
        .where(scoped(scope).where(glBooks));
      await this.audit.record(tx, {
        action: 'gl.books.settings_changed',
        entityType: 'gl_books',
        entityId: scope.organizationId,
        before,
        after,
      });
      return this.dto(tx, scope);
    });
  }

  async startTrial(body: VersionBody, key: string): Promise<GlBooksDto> {
    const scope = this.caller.current().scope;
    const result = await this.command(
      'gl_books.start_trial',
      key,
      body,
      200,
      async (tx, scope, actor) => {
        const row = await this.lockBooksRow(tx, scope);
        this.assertVersion(row.version, body.expectedVersion);
        if (row.state !== 'setup') {
          throw new ConflictException({
            code: 'invalid_transition',
            message: `The books are already ${row.state}`,
          });
        }

        const roleRows = await tx
          .select({ roleKey: glAccountRoles.roleKey })
          .from(glAccountRoles)
          .where(scoped(scope).where(glAccountRoles));
        const configuredRoles = new Set(roleRows.map((role) => role.roleKey));
        const missingRoles = GL_ACCOUNT_ROLES.filter(
          (role) => role.required && !configuredRoles.has(role.key),
        ).map((role) => role.key);
        if (missingRoles.length > 0) {
          throw new GlBooksError(
            'books_roles_missing',
            'Set an account for every required role first',
            {
              roles: missingRoles.join(','),
            },
          );
        }
        const [activeRuleSet] = await tx
          .select({ id: postingRuleSets.id })
          .from(postingRuleSets)
          .where(and(scoped(scope).where(postingRuleSets), eq(postingRuleSets.status, 'active')))
          .limit(1);
        if (!activeRuleSet) {
          throw new GlBooksError('books_no_rule_set', 'Activate a set of posting rules first');
        }
        const [period] = await tx
          .select({ id: fiscalPeriods.id })
          .from(fiscalPeriods)
          .where(scoped(scope).where(fiscalPeriods))
          .limit(1);
        if (!period) throw new GlBooksError('books_no_periods', 'Create a fiscal year first');

        await tx
          .update(glBooks)
          .set({
            state: 'trial',
            currentGeneration: 1,
            trialStartedAt: new Date(),
            trialStartedBy: actor.id,
            version: row.version + 1,
            updatedAt: new Date(),
          })
          .where(scoped(scope).where(glBooks));
        const run = await this.rebuild.startRun(tx, scope, 'rebuild', 1, actor.id);
        await this.audit.record(tx, {
          action: 'gl.books.trial_started',
          entityType: 'gl_books',
          entityId: scope.organizationId,
          after: { state: 'trial', postingRunId: run.id },
        });
        return { books: await this.dto(tx, scope), runId: run.id };
      },
    );
    await this.rebuild.enqueue(scope, result.runId);
    return result.books;
  }

  async startRebuild(body: VersionBody, key: string): Promise<PostingRunDto> {
    const scope = this.caller.current().scope;
    const run = await this.command(
      'gl_books.rebuild',
      key,
      body,
      202,
      async (tx, commandScope, actor) => {
        const row = await this.lockBooksRow(tx, commandScope);
        this.assertVersion(row.version, body.expectedVersion);
        if (row.state !== 'trial') {
          throw new GlBooksError('books_not_trial', 'The books are not in trial');
        }
        if (await this.hasRunningRun(tx, commandScope)) {
          throw new GlBooksError('rebuild_running', 'A rebuild of the books is already running');
        }
        const [maxRow] = await tx
          .select({ generation: postingRuns.generation })
          .from(postingRuns)
          .where(scoped(commandScope).where(postingRuns))
          .orderBy(desc(postingRuns.generation))
          .limit(1);
        const generation = nextGeneration(row.currentGeneration, maxRow?.generation ?? 0);
        const started = await this.rebuild.startRun(
          tx,
          commandScope,
          'rebuild',
          generation,
          actor.id,
        );
        await this.audit.record(tx, {
          action: 'gl.books.rebuild_started',
          entityType: 'posting_runs',
          entityId: started.id,
          after: { postingRunId: started.id, generation },
        });
        return postingRunDto(started);
      },
    );
    await this.rebuild.enqueue(scope, run.id);
    return run;
  }

  async open(body: OpenBooksBody, key: string): Promise<PostingRunDto> {
    const scope = this.caller.current().scope;
    const run = await this.command(
      'gl_books.open',
      key,
      body,
      202,
      async (tx, commandScope, actor) => {
        const row = await this.lockBooksRow(tx, commandScope);
        this.assertVersion(row.version, body.expectedVersion);
        if (row.state !== 'trial') {
          throw new GlBooksError('books_not_trial', 'The books are not in trial');
        }
        if (row.booksStartDate === null) {
          throw new GlBooksError('books_start_date_missing', 'Set the books start date first');
        }
        const books = await this.readBooksView(tx, commandScope);
        const refusal = await openRefusal(tx, commandScope, books);
        if (refusal !== null)
          throw new GlBooksError(refusal.code, refusal.message, refusal.details);
        const [maxRow] = await tx
          .select({ generation: postingRuns.generation })
          .from(postingRuns)
          .where(scoped(commandScope).where(postingRuns))
          .orderBy(desc(postingRuns.generation))
          .limit(1);
        const generation = nextGeneration(row.currentGeneration, maxRow?.generation ?? 0);
        const started = await this.rebuild.startRun(
          tx,
          commandScope,
          'go_live',
          generation,
          actor.id,
        );
        return postingRunDto(started);
      },
    );
    await this.rebuild.enqueue(scope, run.id);
    return run;
  }

  async listRuns(query: {
    limit: number;
    offset: number;
  }): Promise<{ items: PostingRunDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(postingRuns)
          .where(scoped(scope).where(postingRuns))
          .orderBy(desc(postingRuns.startedAt))
          .limit(query.limit)
          .offset(query.offset);
        const [total] = await tx
          .select({ total: count(postingRuns.id) })
          .from(postingRuns)
          .where(scoped(scope).where(postingRuns));
        return { items: rows.map(postingRunDto), total: total?.total ?? 0 };
      },
      READ_ONLY,
    );
  }

  async getRun(id: string, query: PostingRunQuery): Promise<PostingRunDetailDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [run] = await tx
          .select()
          .from(postingRuns)
          .where(scoped(scope).where(postingRuns, eq(postingRuns.id, id)));
        if (!run) throw new NotFoundException({ code: 'not_found', message: 'Not found' });
        if (query.export === '1') {
          await this.audit.record(tx, {
            action: 'gl.posting_run.exported',
            entityType: 'posting_runs',
            entityId: id,
          });
        }
        return {
          ...postingRunDto(run),
          report: {
            tieOuts: (run.report.tieOuts ?? []).map((tieOut) => TieOutDtoSchema.parse(tieOut)),
          },
        };
      },
      query.export === '1' ? undefined : READ_ONLY,
    );
  }

  async assertRunExists(id: string): Promise<void> {
    const { scope, actor } = this.caller.current();
    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [run] = await tx
          .select({ id: postingRuns.id })
          .from(postingRuns)
          .where(scoped(scope).where(postingRuns, eq(postingRuns.id, id)))
          .limit(1);
        if (!run) throw new NotFoundException({ code: 'not_found', message: 'Not found' });
      },
      READ_ONLY,
    );
  }

  async tieOutsNow(query: TieOutQuery): Promise<TieOutDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      (tx) => this.tieOuts.runAll(tx, scope, query.asOf ?? kathmanduDay(new Date())),
      READ_ONLY,
    );
  }

  private async command<T>(
    name: string,
    key: string,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    if (actor.kind !== 'user') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const result = await withIdempotency(
          tx,
          { command: name, key, body: { body, organizationId: scope.organizationId } },
          async () => ({ status, response: await work(tx, scope, actor) }),
        );
        return result.response;
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === '23505' &&
        'constraint' in error &&
        error.constraint === 'posting_runs_tenant_org_running_unique'
      ) {
        throw new GlBooksError('rebuild_running', 'A rebuild of the books is already running');
      }
      throw error;
    }
  }

  private assertVersion(actual: number, expected: number): void {
    if (actual !== expected) {
      throw new ConflictException({
        code: 'conflict',
        message: 'The books were changed by another user',
      });
    }
  }

  private async lockBooksRow(tx: DbTransaction, scope: TxScope) {
    await tx
      .insert(glBooks)
      .values({ ...scope })
      .onConflictDoNothing();
    const [row] = await tx.select().from(glBooks).where(scoped(scope).where(glBooks)).for('update');
    if (!row) throw new Error('books row disappeared while it was locked');
    return row;
  }

  private async hasRunningRun(tx: DbTransaction, scope: TxScope): Promise<boolean> {
    const [row] = await tx
      .select({ id: postingRuns.id })
      .from(postingRuns)
      .where(and(scoped(scope).where(postingRuns), eq(postingRuns.status, 'running')))
      .limit(1);
    return row !== undefined;
  }

  private async dto(
    tx: DbTransaction,
    scope: TxScope,
    row?: typeof glBooks.$inferSelect,
  ): Promise<GlBooksDto> {
    const [booksRow] =
      row === undefined
        ? await tx.select().from(glBooks).where(scoped(scope).where(glBooks))
        : [row];
    const books = await this.readBooksView(tx, scope);
    const unpostedEvents = await this.poster.unpostedCount(tx, scope);
    const [exceptionRow] = await tx
      .select({ total: count(postingExceptions.id) })
      .from(postingExceptions)
      .where(
        and(
          scoped(scope).where(postingExceptions),
          eq(postingExceptions.generation, books.generation),
          eq(postingExceptions.status, 'open'),
        ),
      );
    const [running] = await tx
      .select({ id: postingRuns.id })
      .from(postingRuns)
      .where(and(scoped(scope).where(postingRuns), eq(postingRuns.status, 'running')))
      .limit(1);
    const roleRows = await tx
      .select({ roleKey: glAccountRoles.roleKey })
      .from(glAccountRoles)
      .where(scoped(scope).where(glAccountRoles));
    const roleSet = new Set(roleRows.map((role) => role.roleKey));
    const missingRoles = GL_ACCOUNT_ROLES.filter(
      (role) => role.required && !roleSet.has(role.key),
    ).map((role) => role.key);
    let exampleRows = 0;
    for (const source of this.examples.sources())
      exampleRows += await source.countExample(tx, scope);
    const [activeRuleSet] = await tx
      .select({ id: postingRuleSets.id })
      .from(postingRuleSets)
      .where(and(scoped(scope).where(postingRuleSets), eq(postingRuleSets.status, 'active')))
      .orderBy(desc(postingRuleSets.effectiveFrom))
      .limit(1);
    return glBooksDto(booksRow, {
      unpostedEvents,
      openExceptions: exceptionRow?.total ?? 0,
      runningRunId: running?.id ?? null,
      missingRoles,
      exampleRows,
      activeRuleSetId: activeRuleSet?.id ?? null,
    });
  }

  private readBooksView(tx: DbTransaction, scope: TxScope) {
    return readBooks(tx, scope);
  }
}
