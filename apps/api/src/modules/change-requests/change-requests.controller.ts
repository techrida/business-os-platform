import {
  CreateChangeRequestBodySchema,
  ChangeRequestAssessmentSchema,
  SubmitChangeRequestBodySchema,
  ApplyChangeRequestBodySchema,
  WithdrawChangeRequestBodySchema,
} from '@bos/contracts';
import { Controller, Get, Post, Param, ParseUUIDPipe, Body, Headers } from '@nestjs/common';
import { z } from 'zod';
import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { ChangeRequestsService } from './change-requests.service';

const ApplyCrHttpBodySchema = ApplyChangeRequestBodySchema.extend({
  taxCodeId: z.guid().toLowerCase().optional(),
});

@Controller('v1')
export class ChangeRequestsController {
  constructor(private readonly requests: ChangeRequestsService) {}
  @Get('projects/:projectId/change-requests')
  @Can('change_request.read')
  list(@Param('projectId', ParseUUIDPipe) id: string) {
    return this.requests.list(id);
  }
  @Get('change-requests/:id')
  @Can('change_request.read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.requests.get(id);
  }
  @Post('change-requests')
  @Can('change_request.create')
  create(@Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return this.requests.create(
      parseOr400(CreateChangeRequestBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
  @Post('change-requests/:id/assess')
  @Can('change_request.assess')
  assess(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.requests.assess(id, parseOr400(ChangeRequestAssessmentSchema, body));
  }
  @Post('change-requests/:id/submit')
  @Can('change_request.submit')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.requests.submit(
      id,
      parseOr400(SubmitChangeRequestBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
  @Post('change-requests/:id/apply')
  @Can('change_request.apply')
  apply(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.requests.apply(id, parseOr400(ApplyCrHttpBodySchema, body));
  }
  @Post('change-requests/:id/withdraw')
  @Can('change_request.submit')
  withdraw(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.requests.withdraw(id, parseOr400(WithdrawChangeRequestBodySchema, body));
  }
}
