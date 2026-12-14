import type {
  GlExceptionListQuery,
  IgnoreExceptionBody,
  PostingExceptionDto,
  VersionBody,
} from '@bos/contracts';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { aliasedTable, and, asc, count, eq, type SQL } from 'drizzle-orm';
import { postingEvents, postingExceptions, scoped } from '@bos/db';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { withIdempotency } from '../../../platform/db/idempotency';
import { GlPosterService } from '../engine/gl-poster.service';
import { readBooks } from '../engine/journal-builder';
import { GlBooksCaller } from './gl-books.caller';
import { exceptionText } from './gl-books.rules';

@Injectable()
export class GlExceptionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlBooksCaller,
    private readonly audit: AuditService,
    private readonly poster: GlPosterService,
  ) {}

  list(query: GlExceptionListQuery): Promise<{ items: PostingExceptionDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const books = await readBooks(tx, scope);
        const where = this.listWhere(scope, books.generation, query);
        const event = aliasedTable(postingEvents, 'pe');
        const rows = await tx
          .select({
            exception: postingExceptions,
            eventType: event.event,
            sourceType: event.sourceType,
            sourceId: event.sourceId,
            sourceNumber: event.payload,
            accountingDate: this.poster.eventDateSql(scope),
          })
          .from(postingExceptions)
          .innerJoin(
            event,
            and(
              eq(event.tenantId, postingExceptions.tenantId),
              eq(event.organizationId, postingExceptions.organizationId),
              eq(event.id, postingExceptions.postingEventId),
            ),
          )
          .where(and(where, scoped(scope).where(event)))
          .orderBy(
            asc(this.poster.eventDateSql(scope)),
            asc(postingExceptions.createdAt),
            asc(postingExceptions.id),
          )
          .limit(query.limit)
          .offset(query.offset);
        const [total] = await tx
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
          .where(and(where, scoped(scope).where(event)));
        return {
          items: rows.map(
            ({ exception, eventType, sourceType, sourceId, sourceNumber, accountingDate }) =>
              this.dto(exception, {
                eventType,
                sourceType,
                sourceId,
                sourceNumber:
                  typeof sourceNumber === 'object' &&
                  sourceNumber !== null &&
                  'documentNumber' in sourceNumber
                    ? String(sourceNumber.documentNumber)
                    : null,
                accountingDate: String(accountingDate),
              }),
          ),
          total: total?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  async retry(id: string, body: VersionBody, key: string): Promise<PostingExceptionDto> {
    const { scope } = this.caller.current();
    const event = await this.command(
      'gl_exception.retry',
      key,
      body,
      async (tx, commandScope, _actor) => {
        const exception = await this.lockOpen(tx, commandScope, id, body.expectedVersion);
        await this.audit.record(tx, {
          action: 'gl.exception.retried',
          entityType: 'posting_exceptions',
          entityId: id,
          meta: { attempts: exception.attempts },
        });
        return { postingEventId: exception.postingEventId };
      },
    );
    await this.poster.postOne(scope, event.postingEventId);
    return this.getById(scope, id);
  }

  ignore(id: string, body: IgnoreExceptionBody, key: string): Promise<PostingExceptionDto> {
    return this.command('gl_exception.ignore', key, body, async (tx, scope, actor) => {
      const exception = await this.lockOpen(tx, scope, id, body.expectedVersion);
      await tx
        .update(postingExceptions)
        .set({
          status: 'ignored_with_reason',
          reason: body.reason.trim(),
          resolvedBy: actor.id,
          resolvedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(postingExceptions, eq(postingExceptions.id, exception.id)));
      await this.audit.record(tx, {
        action: 'gl.exception.ignored',
        entityType: 'posting_exceptions',
        entityId: id,
        after: { status: 'ignored_with_reason', reason: body.reason.trim() },
      });
      return this.getWithinTx(tx, scope, id);
    });
  }

  async assertExists(id: string): Promise<void> {
    const { scope, actor } = this.caller.current();
    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [row] = await tx
          .select({ id: postingExceptions.id })
          .from(postingExceptions)
          .where(scoped(scope).where(postingExceptions, eq(postingExceptions.id, id)))
          .limit(1);
        if (!row) throw new NotFoundException({ code: 'not_found', message: 'Not found' });
      },
      READ_ONLY,
    );
  }

  private listWhere(scope: TxScope, generation: number, query: GlExceptionListQuery): SQL {
    return and(
      scoped(scope).where(postingExceptions),
      eq(postingExceptions.generation, generation),
      eq(postingExceptions.status, query.status ?? 'open'),
      ...(query.code ? [eq(postingExceptions.code, query.code)] : []),
    )!;
  }

  private async lockOpen(tx: DbTransaction, scope: TxScope, id: string, expectedVersion: number) {
    const [row] = await tx
      .select()
      .from(postingExceptions)
      .where(scoped(scope).where(postingExceptions, eq(postingExceptions.id, id)))
      .for('update');
    if (!row) throw new NotFoundException({ code: 'not_found', message: 'Not found' });
    if (row.status !== 'open') {
      throw new ConflictException({
        code: 'invalid_transition',
        message: `This exception is already ${row.status}`,
      });
    }
    if (row.attempts !== expectedVersion) {
      throw new ConflictException({
        code: 'conflict',
        message: 'The exception was changed by another user',
      });
    }
    return row;
  }

  private async getById(scope: TxScope, id: string): Promise<PostingExceptionDto> {
    const { actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.getWithinTx(tx, scope, id), READ_ONLY);
  }

  private async getWithinTx(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<PostingExceptionDto> {
    const event = aliasedTable(postingEvents, 'pe');
    const [row] = await tx
      .select({
        exception: postingExceptions,
        eventType: event.event,
        sourceType: event.sourceType,
        sourceId: event.sourceId,
        sourceNumber: event.payload,
        accountingDate: this.poster.eventDateSql(scope),
      })
      .from(postingExceptions)
      .innerJoin(
        event,
        and(
          eq(event.tenantId, postingExceptions.tenantId),
          eq(event.organizationId, postingExceptions.organizationId),
          eq(event.id, postingExceptions.postingEventId),
        ),
      )
      .where(and(scoped(scope).where(postingExceptions), eq(postingExceptions.id, id)))
      .limit(1);
    if (!row) throw new NotFoundException({ code: 'not_found', message: 'Not found' });
    return this.dto(row.exception, {
      eventType: row.eventType,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      sourceNumber:
        typeof row.sourceNumber === 'object' &&
        row.sourceNumber !== null &&
        'documentNumber' in row.sourceNumber
          ? String(row.sourceNumber.documentNumber)
          : null,
      accountingDate: String(row.accountingDate),
    });
  }

  private dto(
    row: typeof postingExceptions.$inferSelect,
    event: {
      eventType: string;
      sourceType: string;
      sourceId: string;
      sourceNumber: string | null;
      accountingDate: string;
    },
  ): PostingExceptionDto {
    return {
      id: row.id,
      postingEventId: row.postingEventId,
      generation: row.generation,
      code: row.code,
      detail: row.detail,
      status: row.status,
      attempts: row.attempts,
      resolvedBy: row.resolvedBy ?? null,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      reason: row.reason ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      ...event,
      reasonText: exceptionText(row.code, row.detail),
    };
  }

  private async command<T>(
    name: string,
    key: string,
    body: unknown,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    if (actor.kind !== 'user')
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    return withTx(this.db, scope, actor, async (tx) => {
      const result = await withIdempotency(
        tx,
        { command: name, key, body: { body, organizationId: scope.organizationId } },
        async () => ({ status: 200, response: await work(tx, scope, actor) }),
      );
      return result.response;
    });
  }
}
