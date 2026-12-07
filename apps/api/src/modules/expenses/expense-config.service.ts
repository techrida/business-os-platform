// Worker-safe expense configuration.
import {
  ROLE_KEYS,
  UpdateExpenseCategoryBodySchema,
  UpdateExpenseLimitBodySchema,
  type CreateExpenseCategoryBody,
  type CreateExpenseLimitBody,
  type ExpenseCategoryDto,
  type ExpenseLimitDto,
  type UpdateExpenseCategoryBody,
  type UpdateExpenseLimitBody,
} from '@bos/contracts';
import { expenseAccounts, expenseCategories, expensePolicyLimits, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { type Actor, type TxScope, withTx, READ_ONLY } from '../../platform/db/tx';
import { parseOr400 } from '../approvals/approvals.controller';
import { badRequest, expensesDbError, notFound, sentExpenseFields } from './expenses.rules';

export type CategoryRow = typeof expenseCategories.$inferSelect;
export type LimitRow = typeof expensePolicyLimits.$inferSelect;

export function toCategoryDto(row: CategoryRow, expenseAccountName: string): ExpenseCategoryDto {
  const { tenantId: _tenant, organizationId: _org, ...data } = row;
  return {
    ...data,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    expenseAccountName,
  };
}

export function toLimitDto(row: LimitRow): ExpenseLimitDto {
  const { tenantId: _tenant, organizationId: _org, ...data } = row;
  return {
    ...data,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class ExpenseConfigService {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async account(tx: DbTransaction, scope: TxScope, id: string, active: boolean) {
    const [row] = await tx
      .select()
      .from(expenseAccounts)
      .where(scoped(scope).where(expenseAccounts, eq(expenseAccounts.id, id)));
    if (!row) throw badRequest('Choose an expense account of this company.');
    if (active && row.status !== 'active') throw badRequest('That expense account is not active.');
    return row;
  }

  listCategories(scope: TxScope, actor: Actor): Promise<ExpenseCategoryDto[]> {
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select({ row: expenseCategories, name: expenseAccounts.name })
          .from(expenseCategories)
          .innerJoin(
            expenseAccounts,
            and(
              eq(expenseCategories.expenseAccountId, expenseAccounts.id),
              eq(expenseCategories.tenantId, expenseAccounts.tenantId),
              eq(expenseCategories.organizationId, expenseAccounts.organizationId),
            ),
          )
          .where(scoped(scope).where(expenseCategories))
          .orderBy(asc(expenseCategories.status), sql`lower(${expenseCategories.name})`);
        return rows.map((r) => toCategoryDto(r.row, r.name));
      },
      READ_ONLY,
    );
  }

  async createCategory(
    scope: TxScope,
    actor: Actor,
    userId: string,
    body: CreateExpenseCategoryBody,
  ): Promise<ExpenseCategoryDto> {
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const account = await this.account(tx, scope, body.expenseAccountId, true);
        const [row] = await tx
          .insert(expenseCategories)
          .values({ ...scope, ...body, createdBy: userId })
          .returning();
        return toCategoryDto(row!, account.name);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async updateCategory(
    scope: TxScope,
    actor: Actor,
    id: string,
    rawBody: unknown,
  ): Promise<ExpenseCategoryDto> {
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .select()
          .from(expenseCategories)
          .where(scoped(scope).where(expenseCategories, eq(expenseCategories.id, id)))
          .for('update');
        if (!row) throw notFound('Expense category');
        const body: UpdateExpenseCategoryBody = parseOr400(
          UpdateExpenseCategoryBodySchema,
          rawBody,
        );
        const account = await this.account(
          tx,
          scope,
          body.category.expenseAccountId ?? row.expenseAccountId,
          body.category.expenseAccountId !== undefined,
        );
        const next = await updateVersioned(tx, expenseCategories, id, body.expectedVersion, {
          ...sentExpenseFields(body.category),
          updatedAt: new Date(),
        });
        return toCategoryDto(next, account.name);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  listLimits(scope: TxScope, actor: Actor): Promise<ExpenseLimitDto[]> {
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(expensePolicyLimits)
          .where(scoped(scope).where(expensePolicyLimits))
          .orderBy(desc(expensePolicyLimits.effectiveFrom), desc(expensePolicyLimits.createdAt));
        return rows.map(toLimitDto);
      },
      READ_ONLY,
    );
  }

  private async validateLimit(tx: DbTransaction, scope: TxScope, body: CreateExpenseLimitBody) {
    if (body.categoryId) {
      const [row] = await tx
        .select({ id: expenseCategories.id })
        .from(expenseCategories)
        .where(
          scoped(scope).where(
            expenseCategories,
            and(eq(expenseCategories.id, body.categoryId), eq(expenseCategories.status, 'active')),
          ),
        );
      if (!row) throw badRequest('Choose an active category.');
    }
    if (body.roleKey != null && !ROLE_KEYS.some((r) => r === body.roleKey))
      throw badRequest('Unknown role.');
    if (body.effectiveTo && body.effectiveTo < body.effectiveFrom)
      throw badRequest('The end date is before the start date.');
  }

  async createLimit(
    scope: TxScope,
    actor: Actor,
    userId: string,
    body: CreateExpenseLimitBody,
  ): Promise<ExpenseLimitDto> {
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        await this.validateLimit(tx, scope, body);
        const [row] = await tx
          .insert(expensePolicyLimits)
          .values({ ...scope, ...body, createdBy: userId })
          .returning();
        return toLimitDto(row!);
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }

  async updateLimit(
    scope: TxScope,
    actor: Actor,
    id: string,
    rawBody: unknown,
  ): Promise<ExpenseLimitDto> {
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .select()
          .from(expensePolicyLimits)
          .where(scoped(scope).where(expensePolicyLimits, eq(expensePolicyLimits.id, id)))
          .for('update');
        if (!row) throw notFound('Expense limit');
        const body: UpdateExpenseLimitBody = parseOr400(UpdateExpenseLimitBodySchema, rawBody);
        const changes = sentExpenseFields(body.limit);
        await this.validateLimit(tx, scope, { ...row, ...changes });
        return toLimitDto(
          await updateVersioned(tx, expensePolicyLimits, id, body.expectedVersion, {
            ...changes,
            updatedAt: new Date(),
          }),
        );
      });
    } catch (error) {
      throw expensesDbError(error) ?? error;
    }
  }
}
