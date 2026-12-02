// /v1/pm/projects/:projectId/shared-documents: the staff side of what the customer portal shows (US-219). Reading
// needs `project.read`; publishing and revoking change what the customer sees, so they need
// `project.milestone.write`, the grant that decides what the customer sees of milestones. Project reach is checked in
// the service.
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
import {
  type ProjectSharedDocumentDto,
  ProjectSharedDocumentsService,
  PublishSharedDocumentBodySchema,
} from './project-shared-documents.service';

@Controller('v1/pm/projects/:projectId/shared-documents')
export class ProjectSharedDocumentsController {
  constructor(private readonly shared: ProjectSharedDocumentsService) {}

  @Get()
  @Can('project.read')
  list(
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<{ items: ProjectSharedDocumentDto[] }> {
    return this.shared.list(projectId);
  }

  /**
   * 201 with the shared row (the existing one when the file is already shared). 422 `document_not_in_project`,
   * `document_not_clean`, `project_read_only`.
   */
  @Post()
  @Can('project.milestone.write')
  publish(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<ProjectSharedDocumentDto> {
    return this.shared.publish(projectId, parseOr400(PublishSharedDocumentBodySchema, body));
  }

  /** 204. 404 when the file is not shared on this project. */
  @Delete(':documentId')
  @HttpCode(204)
  @Can('project.milestone.write')
  revoke(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ): Promise<void> {
    return this.shared.revoke(projectId, documentId);
  }
}
