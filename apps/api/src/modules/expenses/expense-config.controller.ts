// Expense categories and limits routes (P7 unit H14). Reading categories needs `expense.read` (the claim form lists
// them); everything else needs `expense.config.manage`.
import {
  CreateExpenseCategoryBodySchema,
  CreateExpenseLimitBodySchema,
  type ExpenseCategoryDto,
  type ExpenseLimitDto,
} from '@bos/contracts';
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { parseOr400 } from '../approvals/approvals.controller';
import { Can } from '../../platform/authz/decorators';
import { ExpenseConfigService } from './expense-config.service';
import { ExpensesCaller } from './expenses.caller';

@Controller('v1/expenses')
export class ExpenseConfigController {
  constructor(
    private readonly config: ExpenseConfigService,
    private readonly caller: ExpensesCaller,
  ) {}

  @Get('categories')
  @Can('expense.read')
  listCategories(): Promise<ExpenseCategoryDto[]> {
    const { scope, actor } = this.caller.current();
    return this.config.listCategories(scope, actor);
  }

  @Post('categories')
  @Can('expense.config.manage')
  createCategory(@Body() body: unknown): Promise<ExpenseCategoryDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.config.createCategory(
      scope,
      actor,
      principal.userId,
      parseOr400(CreateExpenseCategoryBodySchema, body),
    );
  }

  @Patch('categories/:id')
  @Can('expense.config.manage')
  updateCategory(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ExpenseCategoryDto> {
    const { scope, actor } = this.caller.current();
    return this.config.updateCategory(scope, actor, id, body);
  }

  @Get('limits')
  @Can('expense.config.manage')
  listLimits(): Promise<ExpenseLimitDto[]> {
    const { scope, actor } = this.caller.current();
    return this.config.listLimits(scope, actor);
  }

  @Post('limits')
  @Can('expense.config.manage')
  createLimit(@Body() body: unknown): Promise<ExpenseLimitDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.config.createLimit(
      scope,
      actor,
      principal.userId,
      parseOr400(CreateExpenseLimitBodySchema, body),
    );
  }

  @Patch('limits/:id')
  @Can('expense.config.manage')
  updateLimit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ExpenseLimitDto> {
    const { scope, actor } = this.caller.current();
    return this.config.updateLimit(scope, actor, id, body);
  }
}
