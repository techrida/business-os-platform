import {
  CreateUatSessionBodySchema,
  SendUatSessionBodySchema,
  RequestUatWaiverBodySchema,
} from '@bos/contracts';
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { UatService } from './uat.service';

const ResolveBody = SendUatSessionBodySchema.extend({ status: z.enum(['fixed', 'closed']) });

@Controller('v1/uat-sessions')
export class UatController {
  constructor(private readonly service: UatService) {}
  @Get()
  @Can('uat.read')
  list(@Query('projectId', ParseUUIDPipe) projectId: string) {
    return this.service.list(projectId);
  }
  @Get(':id')
  @Can('uat.read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }
  @Post()
  @Can('uat.write')
  create(@Body() body: unknown) {
    return this.service.create(parseOr400(CreateUatSessionBodySchema, body));
  }
  @Post(':id/send')
  @Can('uat.submit')
  send(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.send(id, parseOr400(SendUatSessionBodySchema, body).expectedVersion);
  }
  @Post(':id/waivers')
  @Can('uat.waiver.request')
  requestWaiver(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.requestWaiver(id, parseOr400(RequestUatWaiverBodySchema, body));
  }
  @Patch(':id/observations/:observationId')
  @Can('uat.write')
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('observationId', ParseUUIDPipe) observationId: string,
    @Body() body: unknown,
  ) {
    const { status, expectedVersion } = parseOr400(ResolveBody, body);
    return this.service.resolveObservation(id, observationId, status, expectedVersion);
  }
}
