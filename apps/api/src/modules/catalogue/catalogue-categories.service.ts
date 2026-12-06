// Item categories (P7 S20): tenant-wide groups of items, nested by parent. Retired, never deleted.
import type {
  CatalogCategoryView,
  CreateCatalogCategoryBody,
  ListCatalogCategoriesQuery,
  UpdateCatalogCategoryBody,
} from '@bos/contracts';
import { catalogCategories, catalogItems } from '@bos/db';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { CatalogueCaller } from './catalogue.caller';
import { CATEGORY_AUDIT_ENTITY } from './catalogue.rules';

type CategoryRow = typeof catalogCategories.$inferSelect;

/** Category loops are refused by walking up at most this many parents. */
const MAX_DEPTH = 50;

const retiredCategory = () =>
  new ConflictException({ code: 'invalid_transition', message: 'That category is retired' });

function categoryView(row: CategoryRow, itemCount: number): CatalogCategoryView {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    parentId: row.parentId,
    status: row.status,
    version: row.version,
    itemCount,
  };
}

@Injectable()
export class CatalogueCategoriesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: CatalogueCaller,
    private readonly audit: AuditService,
  ) {}

  list(query: ListCatalogCategoriesQuery): Promise<CatalogCategoryView[]> {
    const { scope, actor } = this.caller.current();
    const t = catalogCategories;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(t)
          .where(
            and(
              eq(t.tenantId, scope.tenantId),
              query.status?.length ? inArray(t.status, query.status) : undefined,
            ),
          )
          .orderBy(asc(sql`lower(${t.code})`));
        const counts = await tx
          .select({ categoryId: catalogItems.categoryId, n: count() })
          .from(catalogItems)
          .where(eq(catalogItems.tenantId, scope.tenantId))
          .groupBy(catalogItems.categoryId);
        const byCategory = new Map(counts.map((c) => [c.categoryId, c.n]));
        return rows.map((row) => categoryView(row, byCategory.get(row.id) ?? 0));
      },
      READ_ONLY,
    );
  }

  async create(body: CreateCatalogCategoryBody, key: string): Promise<CatalogCategoryView> {
    try {
      return await this.command(
        'catalogue.category.create',
        key,
        null,
        body,
        201,
        async (tx, scope) => {
          if (body.parentId !== undefined) {
            const parent = await this.lock(tx, scope, body.parentId);
            if (parent.status === 'retired') throw retiredCategory();
          }
          const [row] = await tx
            .insert(catalogCategories)
            .values({
              tenantId: scope.tenantId,
              code: body.code,
              name: body.name,
              parentId: body.parentId ?? null,
            })
            .returning();
          const result = categoryView(row!, 0);
          await this.audit.record(tx, {
            action: 'catalogue.category.created',
            entityType: CATEGORY_AUDIT_ENTITY,
            entityId: row!.id,
            after: result,
          });
          return result;
        },
      );
    } catch (error) {
      throw mapUnique(error);
    }
  }

  async update(
    id: string,
    body: UpdateCatalogCategoryBody,
    key: string,
  ): Promise<CatalogCategoryView> {
    try {
      return await this.command(
        'catalogue.category.update',
        key,
        id,
        body,
        200,
        async (tx, scope) => {
          const before = await this.lock(tx, scope, id);
          // The edit form resends the parent it shows; only a real move is checked.
          if (
            typeof body.parentId === 'string' &&
            body.parentId.toLowerCase() !== before.parentId
          ) {
            const parent = await this.lock(tx, scope, body.parentId);
            if (parent.status === 'retired') throw retiredCategory();
            await this.refuseLoop(tx, scope, before.id, parent);
          }
          const statusChanged = body.status !== undefined && body.status !== before.status;
          const row = await updateVersioned(tx, catalogCategories, id, body.expectedVersion, {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
            ...(statusChanged
              ? { status: body.status, retiredAt: body.status === 'retired' ? new Date() : null }
              : {}),
            updatedAt: new Date(),
          });
          const [items] = await tx
            .select({ n: count() })
            .from(catalogItems)
            .where(and(eq(catalogItems.tenantId, scope.tenantId), eq(catalogItems.categoryId, id)));
          const result = categoryView(row, items?.n ?? 0);
          await this.audit.record(tx, {
            action:
              statusChanged && body.status === 'retired'
                ? 'catalogue.category.retired'
                : 'catalogue.category.updated',
            entityType: CATEGORY_AUDIT_ENTITY,
            entityId: id,
            before: categoryView(before, result.itemCount),
            after: result,
          });
          return result;
        },
      );
    } catch (error) {
      throw mapUnique(error);
    }
  }

  /** Walks up from the new parent; meeting `id` means the move would put the category inside itself. */
  private async refuseLoop(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    parent: CategoryRow,
  ): Promise<void> {
    const inside = () =>
      new ConflictException({
        code: 'invalid_transition',
        message: 'A category cannot sit inside itself',
      });
    let current: string | null = parent.id;
    for (let step = 0; current !== null; step += 1) {
      // Deeper than MAX_DEPTH cannot be proven loop-free here, so it is refused like a loop.
      if (current === id || step >= MAX_DEPTH) throw inside();
      const [row] = await tx
        .select({ parentId: catalogCategories.parentId })
        .from(catalogCategories)
        .where(
          and(eq(catalogCategories.tenantId, scope.tenantId), eq(catalogCategories.id, current)),
        );
      current = row?.parentId ?? null;
    }
  }

  /** One write: transaction and the Idempotency-Key replay keyed to the row. The route's @Can decides access. */
  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope) }),
      );
      return done.response;
    });
  }

  private async lock(tx: DbTransaction, scope: TxScope, id: string): Promise<CategoryRow> {
    const [row] = await tx
      .select()
      .from(catalogCategories)
      .where(and(eq(catalogCategories.tenantId, scope.tenantId), eq(catalogCategories.id, id)))
      .for('update');
    if (!row) throw new NotFoundException({ code: 'not_found', message: 'Category not found' });
    return row;
  }
}

/** A used code (any case) is a 409; the transaction is already rolled back. */
function mapUnique(error: unknown): unknown {
  const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
  if (pg?.code === '23505' && pg.constraint === 'catalog_categories_tenant_code_unique')
    return new ConflictException({
      code: 'conflict',
      message: 'A category with this code already exists',
    });
  return error;
}
