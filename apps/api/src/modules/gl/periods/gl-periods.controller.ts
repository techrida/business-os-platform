import {
  CreateFiscalYearBodySchema,
  HardClosePeriodBodySchema,
  ReopenPeriodBodySchema,
  SetPeriodPolicyBodySchema,
  VersionBodySchema,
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
  Put,
} from '@nestjs/common';

import { AnyAuthenticated, Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { GlPeriodsService } from './gl-periods.service';

@Controller('v1/gl')
export class GlPeriodsController {
  constructor(private readonly periods: GlPeriodsService) {}

  @Get('fiscal-years')
  @AnyAuthenticated()
  listYears() {
    return this.periods.listYears();
  }

  @Post('fiscal-years')
  @HttpCode(201)
  @Can('gl.period.close')
  createYear(@Headers('idempotency-key') key: string | undefined, @Body() raw: unknown) {
    return this.periods.createYear(
      parseOr400(CreateFiscalYearBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('periods/:id/soft-close')
  @HttpCode(200)
  @Can('gl.period.close')
  softClose(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.periods.softClose(
      id,
      parseOr400(VersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('periods/:id/reopen')
  @HttpCode(200)
  @Can('gl.period.close')
  reopen(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.periods.reopen(
      id,
      parseOr400(ReopenPeriodBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('periods/:id/hard-close')
  @HttpCode(200)
  @Can('gl.period.close')
  hardClose(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.periods.hardClose(
      id,
      parseOr400(HardClosePeriodBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('periods/:id/reopen-request')
  @HttpCode(200)
  @Can('gl.period.close')
  requestReopen(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.periods.requestReopen(
      id,
      parseOr400(ReopenPeriodBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Get('period-policy')
  @Can('gl.account.read')
  getPolicy() {
    return this.periods.getPolicy();
  }

  @Put('period-policy')
  @Can('gl.period.close')
  setPolicy(@Headers('idempotency-key') key: string | undefined, @Body() raw: unknown) {
    return this.periods.setPolicy(
      parseOr400(SetPeriodPolicyBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
