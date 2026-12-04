import type { Request } from 'express';
import { parseContentLength } from '../../platform/documents/documents.controller';
// Customer project HTTP boundary. The guard checks the route permission before the service checks project ownership.
import {
  CreateDocumentBodySchema,
  PortalMilestoneSignOffBodySchema,
  CreatePortalProjectCommentBodySchema,
  SharePortalDocumentBodySchema,
  SubmitPortalChangeRequestBodySchema,
  DecidePortalChangeRequestBodySchema,
  UatObservationInputSchema,
  PortalUatSignOffBodySchema,
} from '@bos/contracts';
import {
  Controller,
  Get,
  Post,
  Put,
  Req,
  UnsupportedMediaTypeException,
  Param,
  Body,
  Headers,
  ParseUUIDPipe,
} from '@nestjs/common';
import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { PortalProjectsService } from './portal-projects.service';

const FileBody = CreateDocumentBodySchema.pick({
  filename: true,
  declaredMime: true,
  sizeBytes: true,
}).strict();

@Controller('v1/portal/projects')
export class PortalProjectsController {
  constructor(private readonly projects: PortalProjectsService) {}
  @Get()
  @Can('portal.project.read')
  list() {
    return this.projects.list();
  }
  @Get(':id')
  @Can('portal.project.read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.projects.get(id);
  }
  @Get(':id/milestones')
  @Can('portal.project.read')
  milestones(@Param('id', ParseUUIDPipe) id: string) {
    return this.projects.milestones(id);
  }
  @Post(':id/milestones/:milestoneId/sign-off')
  @Can('portal.uat.sign_off')
  signMilestone(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Body() body: unknown,
  ) {
    return this.projects.signMilestone(
      id,
      milestoneId,
      parseOr400(PortalMilestoneSignOffBodySchema, body),
    );
  }
  @Get(':id/comments')
  @Can('portal.project.comment')
  comments(@Param('id', ParseUUIDPipe) id: string) {
    return this.projects.comments(id);
  }
  @Post(':id/comments')
  @Can('portal.project.comment')
  comment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.projects.comment(
      id,
      parseOr400(CreatePortalProjectCommentBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
  @Get(':id/documents')
  @Can('portal.project.read')
  documents(@Param('id', ParseUUIDPipe) id: string) {
    return this.projects.documents(id);
  }
  @Post(':id/files/:ownerType/:ownerId')
  @Can('portal.document.upload')
  createUpload(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('ownerType') ownerType: string,
    @Param('ownerId', ParseUUIDPipe) ownerId: string,
    @Body() body: unknown,
  ) {
    return this.projects.createUpload(id, ownerType, ownerId, parseOr400(FileBody, body));
  }
  @Get(':id/files/:documentId')
  @Can('portal.document.upload')
  uploadStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ) {
    return this.projects.uploadStatus(id, documentId);
  }
  @Put(':id/files/:ownerType/:ownerId/:docId/versions/:verId/content')
  @Can('portal.document.upload')
  upload(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('ownerType') ownerType: string,
    @Param('ownerId', ParseUUIDPipe) ownerId: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @Param('verId', ParseUUIDPipe) verId: string,
    @Req() req: Request,
  ) {
    const length = parseContentLength(req.headers['content-length']);
    if (req.readableEnded) throw new UnsupportedMediaTypeException('Send raw file content');
    return this.projects.receiveUpload(id, ownerType, ownerId, docId, verId, req, length);
  }
  @Post(':id/documents')
  @Can('portal.document.upload')
  share(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.projects.share(
      id,
      parseOr400(SharePortalDocumentBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
  @Get(':id/documents/:documentId/link')
  @Can('portal.project.read')
  link(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ) {
    return this.projects.link(id, documentId);
  }
  @Get(':id/change-requests')
  @Can('portal.project.read')
  requests(@Param('id', ParseUUIDPipe) id: string) {
    return this.projects.requests(id);
  }
  @Get(':id/change-requests/:crId')
  @Can('portal.project.read')
  request(@Param('id', ParseUUIDPipe) id: string, @Param('crId', ParseUUIDPipe) crId: string) {
    return this.projects.request(id, crId);
  }
  @Post(':id/change-requests')
  @Can('portal.change_request.submit')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.projects.submit(
      id,
      parseOr400(SubmitPortalChangeRequestBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
  @Post(':id/change-requests/:crId/decision')
  @Can('portal.change_request.approve')
  decide(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('crId', ParseUUIDPipe) crId: string,
    @Body() body: unknown,
  ) {
    return this.projects.decide(id, crId, parseOr400(DecidePortalChangeRequestBodySchema, body));
  }
  @Get(':id/uat')
  @Can('portal.project.read')
  sessions(@Param('id', ParseUUIDPipe) id: string) {
    return this.projects.sessions(id);
  }
  @Get(':id/uat/:sessionId')
  @Can('portal.project.read')
  session(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.projects.session(id, sessionId);
  }
  /** An observation is customer input on the project, so it needs the comment grant, as a project comment does. */
  @Post(':id/uat/:sessionId/observations')
  @Can('portal.project.comment')
  observe(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.projects.observe(
      id,
      sessionId,
      parseOr400(UatObservationInputSchema, body),
      requireIdempotencyKey(key),
    );
  }
  @Post(':id/uat/:sessionId/sign-off')
  @Can('portal.uat.sign_off')
  signUat(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: unknown,
  ) {
    return this.projects.signUat(id, sessionId, parseOr400(PortalUatSignOffBodySchema, body));
  }
}
