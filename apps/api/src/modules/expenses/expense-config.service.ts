// Expense categories and spending limits (P7 unit H14): Finance's setup. Takes scope and actor as arguments (no
// request store), so it stays worker-safe; the controller passes the caller's.
import {
  type CreateExpenseCategoryBody,
  type CreateExpenseLimitBody,
  type ExpenseCategoryDto,
  type ExpenseLimitDto,
  type UpdateExpenseCategoryBody,
  type UpdateExpenseLimitBody,
} from '@bos/contracts';
import { expenseCategories, expensePolicyLimits } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';

export type CategoryRow = typeof expenseCategories.$inferSelect;
export type LimitRow = typeof expensePolicyLimits.$inferSelect;

export function toCategoryDto(_row: CategoryRow, _expenseAccountName: string): ExpenseCategoryDto {
  throw new Error('not implemented');
}

export function toLimitDto(_row: LimitRow): ExpenseLimitDto {
  throw new Error('not implemented');
}

@Injectable()
export class ExpenseConfigService {
  constructor(@Inject(DB) private readonly db: Db) {}

  listCategories(_scope: TxScope, _actor: Actor): Promise<ExpenseCategoryDto[]> {
    throw new Error('not implemented');
  }

  createCategory(
    _scope: TxScope,
    _actor: Actor,
    _userId: string,
    _body: CreateExpenseCategoryBody,
  ): Promise<ExpenseCategoryDto> {
    throw new Error('not implemented');
  }

  updateCategory(
    _scope: TxScope,
    _actor: Actor,
    _id: string,
    _body: UpdateExpenseCategoryBody,
  ): Promise<ExpenseCategoryDto> {
    throw new Error('not implemented');
  }

  listLimits(_scope: TxScope, _actor: Actor): Promise<ExpenseLimitDto[]> {
    throw new Error('not implemented');
  }

  createLimit(
    _scope: TxScope,
    _actor: Actor,
    _userId: string,
    _body: CreateExpenseLimitBody,
  ): Promise<ExpenseLimitDto> {
    throw new Error('not implemented');
  }

  updateLimit(
    _scope: TxScope,
    _actor: Actor,
    _id: string,
    _body: UpdateExpenseLimitBody,
  ): Promise<ExpenseLimitDto> {
    throw new Error('not implemented');
  }
}
