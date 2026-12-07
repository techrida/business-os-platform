// Expense claim routes (P7 unit H14): create, edit, lines, preview, submit, cancel, list and read. Each handler parses
// its input and makes one service call; the service checks the record (404 for a claim the caller cannot reach).
import {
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

import { Can } from '../../platform/authz/decorators';
import { ExpenseClaimsService } from './expense-claims.service';

@Controller('v1/expenses/claims')
export class ExpenseClaimsController {
  constructor(private readonly claims: ExpenseClaimsService) {}

  @Post()
  @Can('expense.claim')
  create(@Body() _body: unknown): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  @Get()
  @Can('expense.read')
  list(
    @Query() _query: unknown,
    @Res({ passthrough: true }) _res: Response,
  ): Promise<ExpenseClaimListItemDto[]> {
    throw new Error('not implemented');
  }

  @Get(':id')
  @Can('expense.read')
  get(@Param('id', ParseUUIDPipe) _id: string): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  @Patch(':id')
  @Can('expense.claim')
  update(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  @Put(':id/lines')
  @Can('expense.claim')
  putLines(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  @Post(':id/preview')
  @HttpCode(200)
  @Can('expense.read')
  preview(@Param('id', ParseUUIDPipe) _id: string): Promise<ExpenseClaimPreviewDto> {
    throw new Error('not implemented');
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('expense.claim')
  submit(
    @Headers('idempotency-key') _key: string | undefined,
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('expense.claim')
  cancel(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }
}
