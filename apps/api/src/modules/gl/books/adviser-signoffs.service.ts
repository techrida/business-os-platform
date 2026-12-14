import type { AdviserSignoffDto, RecordSignoffBody } from '@bos/contracts';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { adviserSignoffs, documents, scoped } from '@bos/db';
import { and, desc, eq, isNull } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { withIdempotency } from '../../../platform/db/idempotency';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlBooksCaller } from './gl-books.caller';
import { GlBooksError } from './gl-books.errors';
import { ADVISER_SIGNOFF_OWNER_TYPE } from './adviser-signoff-owner.policy';
import { assertNotInfected } from '../../../platform/documents/documents.service';

@Injectable()
export class AdviserSignoffsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlBooksCaller,
    private readonly audit: AuditService,
    private readonly examples: ExampleConfigRegistry,
  ) {}

  list(): Promise<AdviserSignoffDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(adviserSignoffs)
          .where(scoped(scope).where(adviserSignoffs))
          .orderBy(desc(adviserSignoffs.createdAt));
        return rows.map((row) => this.dto(row));
      },
      READ_ONLY,
    );
  }

  record(body: RecordSignoffBody, key: string): Promise<AdviserSignoffDto> {
    return this.command('gl_signoff.record', key, body, 201, async (tx, scope, actor) => {
      const sources = this.examples.sources();
      for (const cover of body.covers) {
        if (!sources.some((source) => source.table === cover.table)) {
          throw new GlBooksError('signoff_table_unknown', 'This list cannot be signed off', {
            table: cover.table,
          });
        }
      }
      const [document] = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            scoped(scope).where(documents),
            eq(documents.id, body.documentId),
            eq(documents.ownerType, ADVISER_SIGNOFF_OWNER_TYPE),
            eq(documents.ownerId, scope.organizationId),
            isNull(documents.removedAt),
          ),
        )
        .limit(1);
      if (!document) {
        throw new GlBooksError('signoff_document_missing', 'Attach the signed letter');
      }
      await assertNotInfected(tx, scope, [body.documentId]);
      const [row] = await tx
        .insert(adviserSignoffs)
        .values({
          ...scope,
          area: body.area,
          adviserName: body.adviserName,
          firm: body.firm ?? null,
          signedOn: body.signedOn,
          documentId: body.documentId,
          covers: body.covers,
          note: body.note ?? null,
          recordedBy: actor.id,
        })
        .returning();
      if (!row) throw new Error('adviser sign-off was not recorded');
      for (const cover of body.covers) {
        const source = sources.find((candidate) => candidate.table === cover.table);
        if (!source) throw new Error(`sign-off source disappeared: ${cover.table}`);
        await source.markReviewed(tx, scope, cover.ids, row.id);
      }
      await this.audit.record(tx, {
        action: 'gl.signoff.recorded',
        entityType: 'adviser_signoffs',
        entityId: row.id,
        after: { area: row.area, covers: row.covers },
      });
      return this.dto(row);
    });
  }

  private dto(row: typeof adviserSignoffs.$inferSelect): AdviserSignoffDto {
    return {
      id: row.id,
      area: row.area,
      adviserName: row.adviserName,
      firm: row.firm ?? null,
      signedOn: row.signedOn,
      documentId: row.documentId,
      covers: row.covers as AdviserSignoffDto['covers'],
      note: row.note ?? null,
      recordedBy: row.recordedBy,
      createdAt: row.createdAt.toISOString(),
    };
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
    return withTx(this.db, scope, actor, async (tx) => {
      const result = await withIdempotency(
        tx,
        { command: name, key, body: { body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return result.response;
    });
  }
}
