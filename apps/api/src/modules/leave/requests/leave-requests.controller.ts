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
import {
  CreateLeaveRequestBodySchema,
  DecideLeaveCancelBodySchema,
  LeaveCancelRequestBodySchema,
  LeaveRequestInputSchema,
  ListLeaveRequestsQuerySchema,
  PeopleVersionBodySchema,
  UpdateLeaveRequestBodySchema,
  type LeaveOverviewDto,
  type LeaveRequestDto,
  type LeaveRequestPreviewDto,
} from '@bos/contracts';
import { Can } from '../../../platform/authz/decorators';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { setTotalCount } from '../../../platform/list';
import { LeaveRequestsService } from './leave-requests.service';
import { parseOr400 } from '../../approvals/approvals.controller';

@Controller('v1/leave/requests')
export class LeaveRequestsController {
  constructor(private readonly requests: LeaveRequestsService) {}
  @Post('preview') @HttpCode(200) @Can('leave.request') preview(
    @Body() body: unknown,
  ): Promise<LeaveRequestPreviewDto> {
    return this.requests.preview(parseOr400(LeaveRequestInputSchema, body));
  }
  @Post() @Can('leave.request') create(@Body() body: unknown): Promise<LeaveRequestDto> {
    return this.requests.create(parseOr400(CreateLeaveRequestBodySchema, body));
  }
  @Patch(':id') @Can('leave.request') update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<LeaveRequestDto> {
    return this.requests.update(id, parseOr400(UpdateLeaveRequestBodySchema, body));
  }
  @Post(':id/submit') @HttpCode(200) @Can('leave.request') submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<LeaveRequestDto> {
    return this.requests.submit(
      id,
      parseOr400(PeopleVersionBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
  @Post(':id/cancel') @HttpCode(200) @Can('leave.request') cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<LeaveRequestDto> {
    return this.requests.cancel(id, parseOr400(PeopleVersionBodySchema, body));
  }
  @Post(':id/cancel-request') @HttpCode(200) @Can('leave.request') askToCancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<LeaveRequestDto> {
    return this.requests.askToCancel(id, parseOr400(LeaveCancelRequestBodySchema, body));
  }
  @Post(':id/cancel-request/decide') @HttpCode(200) @Can('leave.balance.adjust') decideCancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<LeaveRequestDto> {
    return this.requests.decideCancel(id, parseOr400(DecideLeaveCancelBodySchema, body));
  }
  @Post(':id/evidence-seen') @HttpCode(200) @Can('leave.sensitive.read') evidenceSeen(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<LeaveRequestDto> {
    return this.requests.markEvidenceSeen(id, parseOr400(PeopleVersionBodySchema, body));
  }
  @Get() @Can('leave.read') async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LeaveRequestDto[]> {
    const result = await this.requests.list(parseOr400(ListLeaveRequestsQuerySchema, query));
    setTotalCount(res, result.total);
    return result.items;
  }
  @Get(':id') @Can('leave.read') get(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<LeaveRequestDto> {
    return this.requests.get(id);
  }
}
@Controller('v1/leave')
export class LeaveOverviewController {
  constructor(private readonly requests: LeaveRequestsService) {}
  @Get('overview') @Can('leave.read') overview(): Promise<LeaveOverviewDto> {
    return this.requests.overview();
  }
}
