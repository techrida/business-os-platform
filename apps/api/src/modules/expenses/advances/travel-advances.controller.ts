import {
  AdvanceOutstandingQuerySchema,
  AdvanceReasonBodySchema,
  AdvanceWriteOffBodySchema,
  CreateTravelAdvanceBodySchema,
  ListTravelAdvancesQuerySchema,
  PeopleVersionBodySchema,
  UpdateTravelAdvanceBodySchema,
  type AdvanceOutstandingDto,
  type TravelAdvanceDto,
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
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list/total-count';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { AdvancesService } from './travel-advances.service';

@Controller('v1/expenses/advances')
export class TravelAdvancesController {
  constructor(private readonly advances: AdvancesService) {}

  @Post()
  @Can('expense.claim')
  create(@Body() body: unknown): Promise<TravelAdvanceDto> {
    return this.advances.create(parseOr400(CreateTravelAdvanceBodySchema, body));
  }

  @Get()
  @Can('expense.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TravelAdvanceDto[]> {
    const result = await this.advances.list(parseOr400(ListTravelAdvancesQuerySchema, query));
    setTotalCount(res, result.total);
    return result.items;
  }

  @Get('outstanding')
  @Can('expense.read')
  outstanding(@Query() query: unknown): Promise<AdvanceOutstandingDto> {
    return this.advances.outstandingReport(parseOr400(AdvanceOutstandingQuerySchema, query));
  }

  @Get(':id')
  @Can('expense.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<TravelAdvanceDto> {
    return this.advances.get(id);
  }

  @Patch(':id')
  @Can('expense.claim')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<TravelAdvanceDto> {
    return this.advances.update(id, parseOr400(UpdateTravelAdvanceBodySchema, body));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('expense.claim')
  submit(
    @Headers('idempotency-key') key: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<TravelAdvanceDto> {
    return this.advances.submit(
      id,
      parseOr400(PeopleVersionBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('expense.claim')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<TravelAdvanceDto> {
    return this.advances.cancel(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post(':id/refund-request')
  @HttpCode(200)
  @Can('expense.read')
  refundRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<TravelAdvanceDto> {
    return this.advances.requestRefund(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post(':id/send-to-recovery')
  @HttpCode(200)
  @Can('expense.advance.recover')
  sendToRecovery(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<TravelAdvanceDto> {
    return this.advances.sendToRecovery(id, parseOr400(AdvanceReasonBodySchema, body));
  }

  @Post(':id/write-off')
  @HttpCode(200)
  @Can('expense.advance.recover')
  writeOff(
    @Headers('idempotency-key') key: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<TravelAdvanceDto> {
    return this.advances.writeOff(
      id,
      parseOr400(AdvanceWriteOffBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
}
