// Expense categories and limits routes (P7 unit H14). Reading categories needs `expense.read` (the claim form lists
// them); everything else needs `expense.config.manage`.
import { type ExpenseCategoryDto, type ExpenseLimitDto } from '@bos/contracts';
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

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
    throw new Error('not implemented');
  }

  @Post('categories')
  @Can('expense.config.manage')
  createCategory(@Body() _body: unknown): Promise<ExpenseCategoryDto> {
    throw new Error('not implemented');
  }

  @Patch('categories/:id')
  @Can('expense.config.manage')
  updateCategory(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<ExpenseCategoryDto> {
    throw new Error('not implemented');
  }

  @Get('limits')
  @Can('expense.config.manage')
  listLimits(): Promise<ExpenseLimitDto[]> {
    throw new Error('not implemented');
  }

  @Post('limits')
  @Can('expense.config.manage')
  createLimit(@Body() _body: unknown): Promise<ExpenseLimitDto> {
    throw new Error('not implemented');
  }

  @Patch('limits/:id')
  @Can('expense.config.manage')
  updateLimit(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<ExpenseLimitDto> {
    throw new Error('not implemented');
  }
}
