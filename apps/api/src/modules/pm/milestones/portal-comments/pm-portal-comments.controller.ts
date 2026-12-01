// /v1/pm/projects/:projectId/portal-comments: staff read and write the thread the customer sees. Every route needs
// `project.read` (the design gives staff comments no permission of their own); project reach and the own-comment
// rule are the service's.
import { CreatePortalProjectCommentBodySchema } from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { Can } from '../../../../platform/authz/decorators';
import { parseOr400 } from '../../../approvals/approvals.controller';
import { type PmPortalCommentDto, PmPortalCommentsService } from './pm-portal-comments.service';

@Controller('v1/pm/projects/:projectId/portal-comments')
export class PmPortalCommentsController {
  constructor(private readonly comments: PmPortalCommentsService) {}

  @Get()
  @Can('project.read')
  list(
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<{ items: PmPortalCommentDto[] }> {
    return this.comments.list(projectId);
  }

  /** 201. 400 when the body is blank or longer than 10,000 characters. */
  @Post()
  @Can('project.read')
  create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<PmPortalCommentDto> {
    return this.comments.create(
      projectId,
      parseOr400(CreatePortalProjectCommentBodySchema, body).body,
    );
  }

  /** 204. 403 for someone else's comment, 404 when absent or already deleted. */
  @Delete(':commentId')
  @HttpCode(204)
  @Can('project.read')
  remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ): Promise<void> {
    return this.comments.remove(projectId, commentId);
  }
}
