// HTTP routes of project handovers (P5-U3, US-204/205, D-P5-15). Thin on purpose: parsing here, every rule in
// HandoversService. Each route names its permission with @Can (route level); the service then checks the caller is
// on this handover (its sales order's people, the proposed Project Manager) and keeps reads inside the acting
// entity, so a handover of another entity is a 404. The decision is idempotent on its Idempotency-Key, because it
// creates the project; the other commands carry the handover version, so a stale retry is a plain 409.
import {
  DecideHandoverBodySchema,
  type HandoverDto,
  HandoverStatusSchema,
  limitOffset,
  p5Id,
  ReassignProjectManagerBodySchema,
  SaveHandoverBodySchema,
  SubmitHandoverBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { HandoversService } from './handovers.service';

/** `GET /v1/handovers`: one status and one sales order at most (HandoverListFilter), then one page. */
export const ListHandoversQuerySchema = z.strictObject({
  status: HandoverStatusSchema.optional(),
  salesOrderId: p5Id.optional(),
  ...limitOffset(),
});

/** `POST /v1/handovers`: one handover per confirmed sales order. Not in @bos/contracts yet (follow-up). */
export const CreateHandoverBodySchema = z.strictObject({
  salesOrderId: p5Id,
});

@Controller('v1/handovers')
export class HandoversController {
  constructor(private readonly handovers: HandoversService) {}

  /** 200 with a bare array of HandoverDto; X-Total-Count is every match the caller reads, not this page. */
  @Get()
  @Can('project.handover.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<HandoverDto[]> {
    const { items, total } = await this.handovers.list(parseOr400(ListHandoversQuerySchema, query));
    setTotalCount(res, total);
    return items;
  }

  /** 201 with the draft HandoverDto. 404 for a sales order outside the entity; 409 not confirmed or a second one. */
  @Post()
  @Can('project.handover.write')
  create(@Body() body: unknown): Promise<HandoverDto> {
    return this.handovers.create(parseOr400(CreateHandoverBodySchema, body));
  }

  /** 200 with the HandoverDto. 404 for a handover the caller cannot read. */
  @Get(':id')
  @Can('project.handover.read')
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<HandoverDto> {
    return this.handovers.get(id);
  }

  /** 200 with the saved checklist. 409 for a stale version or a handover that is not draft or returned. */
  @Put(':id')
  @Can('project.handover.write')
  save(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<HandoverDto> {
    return this.handovers.save(id, parseOr400(SaveHandoverBodySchema, body));
  }

  /** 201 with the submitted handover. 422 while a checklist item or the commercial evidence is missing. */
  @Post(':id/submit')
  @Can('project.handover.submit')
  submit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<HandoverDto> {
    return this.handovers.submit(id, parseOr400(SubmitHandoverBodySchema, body));
  }

  /**
   * 201 with the decided handover: accept creates the project, return sends it back with a reason. 400 without an
   * Idempotency-Key or with a bad body; 409 when it is not waiting for a decision.
   */
  @Post(':id/decision')
  @Can('project.handover.decide')
  decide(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<HandoverDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.handovers.decide(id, parseOr400(DecideHandoverBodySchema, body), key);
  }

  /** 201 with the handover and its new proposed Project Manager (PMO or Management, while submitted or returned). */
  @Post(':id/project-manager')
  @Can('project.reassign_pm')
  reassignProjectManager(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<HandoverDto> {
    return this.handovers.reassignProjectManager(
      id,
      parseOr400(ReassignProjectManagerBodySchema, body),
    );
  }
}
