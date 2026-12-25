// HTTP routes for what happens to a work item after it exists (progress, Kanban move, relations, internal comments)
// and for the items a saved view selects. Thin like PmWorkItemsController: bodies are parsed with the contracts
// where they have a schema, and every record rule lives in PmWorkItemActivityService.
import {
  MovePmWorkItemBodySchema,
  type PmWorkItemDto,
  PmRelationBodySchema,
  PmWorkItemProgressBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';

import { Can } from '../../../platform/authz/decorators';
import type { DocumentDto } from '../../../platform/documents/documents.service';
import { parseOr400 } from '../../approvals/approvals.controller';
import {
  PmWorkItemActivityService,
  type PmWorkItemCommentDto,
  type PmWorkItemRelationDto,
} from './pm-work-item-activity.service';

// The contracts have no comment body yet. Editor HTML, like `descriptionHtml`; the column allows 200,000 characters.
const AddPmWorkItemCommentBodySchema = z.strictObject({
  commentHtml: z.string().trim().min(1).max(200000),
});

const ViewWorkItemsQuerySchema = z.strictObject({
  includeArchived: z.enum(['true', 'false']).optional(),
});

@Controller('v1/pm/projects/:projectId/work-items')
export class PmWorkItemActivityController {
  constructor(private readonly activity: PmWorkItemActivityService) {}

  /**
   * 200 with the item. State change and/or internal comment by the PM, a writer, or an assignee (403 otherwise);
   * 409 stale version, 422 on a rule.
   */
  @Post(':id/progress')
  @HttpCode(200)
  @Can('pm.work_item.progress')
  progress(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmWorkItemDto> {
    return this.activity.progress(projectId, id, parseOr400(PmWorkItemProgressBodySchema, body));
  }

  /**
   * 200 with the item at its new state and sort order. `pm.work_item.read` is a prerequisite: someone who cannot read
   * the board cannot use it, so write without read is a 403 here. Past it, the service lets writers move, and the PM or
   * a team member holding progress (D3). 403 for anyone else, 404 for an item the caller may not see, 409 stale
   * version.
   */
  @Post(':id/move')
  @HttpCode(200)
  @Can('pm.work_item.read')
  move(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmWorkItemDto> {
    return this.activity.move(projectId, id, parseOr400(MovePmWorkItemBodySchema, body));
  }

  /** 200 with the ordered pair's relation (inserted, retyped or unchanged). 422 for itself or a foreign item. */
  @Post(':id/relations')
  @HttpCode(200)
  @Can('pm.work_item.write')
  setRelation(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmWorkItemRelationDto> {
    return this.activity.setRelation(projectId, id, parseOr400(PmRelationBodySchema, body));
  }

  /** 204. The body names the pair and type to remove; 404 when there is no such relation. */
  @Delete(':id/relations')
  @HttpCode(204)
  @Can('pm.work_item.write')
  removeRelation(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.activity.removeRelation(projectId, id, parseOr400(PmRelationBodySchema, body));
  }

  /**
   * 200 with the live comments, oldest first. Internal (staff only): whoever may read the item; 404 for an item the
   * caller may not see.
   */
  @Get(':id/comments')
  @Can('pm.work_item.read')
  listComments(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PmWorkItemCommentDto[]> {
    return this.activity.listComments(projectId, id);
  }

  /**
   * 200 with the live documents attached to the item and their versions. Whoever may read the item; 404 for an item
   * the caller may not see.
   */
  @Get(':id/documents')
  @Can('pm.work_item.read')
  listDocuments(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<DocumentDto[]> {
    return this.activity.listDocuments(projectId, id);
  }

  /**
   * 200 with the item's relations, oldest first. Whoever may read the item; 404 for an item the caller may not see.
   */
  @Get(':id/relations')
  @Can('pm.work_item.read')
  listRelations(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PmWorkItemRelationDto[]> {
    return this.activity.listRelations(projectId, id);
  }

  /** 201 with the comment. The PM, writers and the item's assignees (403 otherwise). */
  @Post(':id/comments')
  @Can('pm.work_item.progress')
  addComment(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PmWorkItemCommentDto> {
    const parsed = parseOr400(AddPmWorkItemCommentBodySchema, body);
    return this.activity.addComment(projectId, id, parsed.commentHtml);
  }

  /**
   * 204. Soft-deletes the caller's own comment while they may still progress the item; another person's comment, or
   * an author no longer assigned, is 403; a deleted or unknown one 404.
   */
  @Delete(':id/comments/:commentId')
  @HttpCode(204)
  @Can('pm.work_item.progress')
  deleteComment(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ): Promise<void> {
    return this.activity.deleteComment(projectId, id, commentId);
  }
}

@Controller('v1/pm/projects/:projectId/views')
export class PmWorkItemViewsController {
  constructor(private readonly activity: PmWorkItemActivityService) {}

  /**
   * 200 with the items the saved view's filters select, in sort order. 404 when the project is out of reach or the
   * view is someone else's private view; 422 when its stored filters are malformed.
   */
  @Get(':viewId/work-items')
  @Can('pm.work_item.read')
  list(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('viewId', ParseUUIDPipe) viewId: string,
    @Query() query: unknown,
  ): Promise<PmWorkItemDto[]> {
    const parsed = parseOr400(ViewWorkItemsQuerySchema, query);
    return this.activity.listForView(projectId, viewId, {
      includeArchived: parsed.includeArchived === 'true',
    });
  }
}
