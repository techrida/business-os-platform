// HTTP routes for the work items of one project (US-209). Thin: bodies are parsed with the contracts, every record
// rule (PM only, project reach, assignee-only fields, versions) lives in PmWorkItemsService. Each route's @Can is the
// coarse permission; the service decides whether this project and this item are within it.
import {
  AssignPmWorkItemBodySchema,
  CreatePmWorkItemBodySchema,
  type PmWorkItemDto,
  UpdatePmWorkItemBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { PmWorkItemsService } from './pm-work-items.service';

const ListPmWorkItemsQuerySchema = z.strictObject({
  filters: z.string().min(1).max(8000).optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
});

@Controller('v1/pm/projects/:projectId/work-items')
export class PmWorkItemsController {
  constructor(private readonly workItems: PmWorkItemsService) {}

  /**
   * 200 with the items in sort order: all of them for a reader at `all` or the PM, else only those assigned to the
   * caller. 404 when the project is out of reach, 422 on a bad `filters` expression.
   */
  @Get()
  @Can('pm.work_item.read')
  list(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query() query: unknown,
  ): Promise<PmWorkItemDto[]> {
    const parsed = parseOr400(ListPmWorkItemsQuerySchema, query);
    return this.workItems.list(projectId, {
      filters: parsed.filters,
      includeArchived: parsed.includeArchived === 'true',
    });
  }

  /**
   * 200 with the item, archived or not. 404 when the project is out of reach, the item is not one of its, or the
   * caller's grant shows only their own items and this one is not assigned to them.
   */
  @Get(':id')
  @Can('pm.work_item.read')
  getOne(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PmWorkItemDto> {
    return this.workItems.getOne(projectId, id);
  }

  /** 201 with the new item. 403 unless the caller is the project's PM; 422 on a rule (team, state, parent, ...). */
  @Post()
  @Can('pm.work_item.write')
  create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<PmWorkItemDto> {
    return this.workItems.create(projectId, parseOr400(CreatePmWorkItemBodySchema, body));
  }

  /**
   * 200 with the item. Guarded by `progress`, the lowest grant that may edit: the PM and an assignee change only the
   * state and the description, writers (`pm.work_item.write` reach) change the rest. 403, 409 stale version, 422.
   */
  @Patch(':id')
  @Can('pm.work_item.progress')
  update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmWorkItemDto> {
    return this.workItems.update(projectId, id, parseOr400(UpdatePmWorkItemBodySchema, body));
  }

  /** 200 with the item. Replaces the assignee set; PM only (403), team members only (422), 409 stale version. */
  @Post(':id/assign')
  @HttpCode(200)
  @Can('pm.work_item.assign')
  assign(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmWorkItemDto> {
    return this.workItems.assign(projectId, id, parseOr400(AssignPmWorkItemBodySchema, body));
  }

  /** 200 with the archived item; repeating it is a no-op. 403 without write reach on the project. */
  @Post(':id/archive')
  @HttpCode(200)
  @Can('pm.work_item.write')
  archive(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PmWorkItemDto> {
    return this.workItems.archive(projectId, id);
  }
}
