import type { BankReconciliationDetailDto, BankReconciliationDto } from '@bos/contracts';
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

import { Can } from '../../../platform/authz/decorators';
import { BankReconciliationsService } from './bank-reconciliations.service';

@Controller('v1/bank/reconciliations')
export class BankReconciliationsController {
  constructor(private readonly reconciliations: BankReconciliationsService) {}

  @Get()
  @Can('bank.read')
  list(
    @Query() _raw: unknown,
    @Res({ passthrough: true }) _res: Response,
  ): Promise<BankReconciliationDto[]> {
    throw new Error('not implemented');
  }

  @Get(':id')
  @Can('bank.read')
  get(@Param('id', ParseUUIDPipe) _id: string): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  @Post()
  @HttpCode(201)
  @Can('bank.reconcile')
  start(
    @Headers('idempotency-key') _key: string | undefined,
    @Body() _raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  @Post(':id/match')
  @HttpCode(200)
  @Can('bank.reconcile')
  match(
    @Param('id', ParseUUIDPipe) _id: string,
    @Headers('idempotency-key') _key: string | undefined,
    @Body() _raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  @Post(':id/unmatch')
  @HttpCode(200)
  @Can('bank.reconcile')
  unmatch(
    @Param('id', ParseUUIDPipe) _id: string,
    @Headers('idempotency-key') _key: string | undefined,
    @Body() _raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  @Post(':id/exclude')
  @HttpCode(200)
  @Can('bank.reconcile')
  exclude(
    @Param('id', ParseUUIDPipe) _id: string,
    @Headers('idempotency-key') _key: string | undefined,
    @Body() _raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('bank.reconcile')
  submit(
    @Param('id', ParseUUIDPipe) _id: string,
    @Headers('idempotency-key') _key: string | undefined,
    @Body() _raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @Can('bank.reconcile')
  reopen(
    @Param('id', ParseUUIDPipe) _id: string,
    @Headers('idempotency-key') _key: string | undefined,
    @Body() _raw: unknown,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }
}
