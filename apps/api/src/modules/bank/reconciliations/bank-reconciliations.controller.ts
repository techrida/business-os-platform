import {
  BankReconciliationListQuerySchema,
  ExcludeStatementLineBodySchema,
  MatchBodySchema,
  ReopenReconciliationBodySchema,
  StartBankReconciliationBodySchema,
  UnmatchBodySchema,
  VersionBodySchema,
  type BankReconciliationDetailDto,
  type BankReconciliationDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { setTotalCount } from '../../../platform/list/total-count';
import { Can } from '../../../platform/authz/decorators';
import { BankReconciliationsService } from './bank-reconciliations.service';

@Controller('v1/bank/reconciliations')
export class BankReconciliationsController {
  constructor(private readonly reconciliations: BankReconciliationsService) {}

  @Get()
  @Can('bank.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BankReconciliationDto[]> {
    const query = parseOr400(BankReconciliationListQuerySchema, raw);
    const result = await this.reconciliations.list(query);
    setTotalCount(res, result.total);
    return result.rows;
  }

  @Get(':id')
  @Can('bank.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<BankReconciliationDetailDto> {
    return this.reconciliations.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('bank.reconcile')
  start(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    const body = parseOr400(StartBankReconciliationBodySchema, raw);
    return this.reconciliations.start(body, requireIdempotencyKey(key));
  }

  @Post(':id/match')
  @HttpCode(200)
  @Can('bank.reconcile')
  match(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    const body = parseOr400(MatchBodySchema, raw);
    return this.reconciliations.match(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/unmatch')
  @HttpCode(200)
  @Can('bank.reconcile')
  unmatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    const body = parseOr400(UnmatchBodySchema, raw);
    return this.reconciliations.unmatch(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/exclude')
  @HttpCode(200)
  @Can('bank.reconcile')
  exclude(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    const body = parseOr400(ExcludeStatementLineBodySchema, raw);
    return this.reconciliations.exclude(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('bank.reconcile')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    const body = parseOr400(VersionBodySchema, raw);
    return this.reconciliations.submit(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @Can('bank.reconcile')
  reopen(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    const body = parseOr400(ReopenReconciliationBodySchema, raw);
    return this.reconciliations.reopen(id, body, requireIdempotencyKey(key));
  }
}
