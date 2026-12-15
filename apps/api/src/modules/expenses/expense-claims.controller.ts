// Expense claim routes (P7 unit H14): create, edit, lines, preview, submit, cancel, list and read. Each handler parses
// its input and makes one service call; the service checks the record (404 for a claim the caller cannot reach).
import {
  CreateExpenseClaimBodySchema,
  LinkClaimAdvanceBodySchema,
  ListExpenseClaimsQuerySchema,
  type ExpenseClaimDto,
  type ExpenseClaimListItemDto,
  type ExpenseClaimPreviewDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { parseOr400 } from '../approvals/approvals.controller';
import { setTotalCount } from '../../platform/list/total-count';
import { Can } from '../../platform/authz/decorators';
import { ExpenseClaimsService } from './expense-claims.service';

@Controller('v1/expenses/claims')
export class ExpenseClaimsController {
  constructor(private readonly claims: ExpenseClaimsService) {}

  @Post()
  @Can('expense.claim')
  create(@Body() body: unknown): Promise<ExpenseClaimDto> {
    return this.claims.create(parseOr400(CreateExpenseClaimBodySchema, body));
  }

  @Get()
  @Can('expense.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ExpenseClaimListItemDto[]> {
    const result = await this.claims.list(parseOr400(ListExpenseClaimsQuerySchema, query));
    setTotalCount(res, result.total);
    return result.items;
  }

  @Get(':id')
  @Can('expense.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<ExpenseClaimDto> {
    return this.claims.get(id);
  }

  @Patch(':id')
  @Can('expense.claim')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ExpenseClaimDto> {
    return this.claims.update(id, body);
  }

  @Put(':id/lines')
  @Can('expense.claim')
  putLines(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ExpenseClaimDto> {
    return this.claims.putLines(id, body);
  }

  @Post(':id/preview')
  @HttpCode(200)
  @Can('expense.read')
  preview(@Param('id', ParseUUIDPipe) id: string): Promise<ExpenseClaimPreviewDto> {
    return this.claims.preview(id);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('expense.claim')
  submit(
    @Headers('idempotency-key') key: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ExpenseClaimDto> {
    return this.claims.submit(id, body, key);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('expense.claim')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ExpenseClaimDto> {
    return this.claims.cancel(id, body);
  }

  @Post(':id/link-advance')
  @HttpCode(200)
  @Can('expense.claim')
  linkAdvance(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ExpenseClaimDto> {
    return this.claims.linkAdvance(id, parseOr400(LinkClaimAdvanceBodySchema, body));
  }
}
