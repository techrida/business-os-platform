// Customer portal routes for evidence files on a quotation version (C28, US-219): declare a file, PUT its bytes, read
// its scan state (the portal waits until it is clean, changes register section 2), and send a missing document after
// the acceptance. The `:id` is a quotation version id, as for accept. Every rule is in PortalEvidenceService.
import { CreateDocumentBodySchema } from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request } from 'express';

import { Can } from '../../platform/authz/decorators';
import { parseContentLength } from '../../platform/documents/documents.controller';
import { parseOr400 } from '../approvals/approvals.controller';
import { PortalEvidenceService } from './portal-evidence.service';

const FileBody = CreateDocumentBodySchema.pick({
  filename: true,
  declaredMime: true,
  sizeBytes: true,
}).strict();

@Controller('v1/portal/quotations')
export class PortalEvidenceController {
  constructor(private readonly evidence: PortalEvidenceService) {}

  @Post(':id/evidence-files')
  @Can('portal.document.upload')
  createUpload(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.evidence.createUpload(id, parseOr400(FileBody, body));
  }

  @Put(':id/evidence-files/:docId/versions/:verId/content')
  @Can('portal.document.upload')
  upload(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @Param('verId', ParseUUIDPipe) verId: string,
    @Req() req: Request,
  ) {
    const length = parseContentLength(req.headers['content-length']);
    if (req.readableEnded) throw new UnsupportedMediaTypeException('Send raw file content');
    return this.evidence.receiveUpload(id, docId, verId, req, length);
  }

  @Get(':id/evidence-files/:documentId')
  @Can('portal.document.upload')
  uploadStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ) {
    return this.evidence.uploadStatus(id, documentId);
  }

  /** 201 with the customer's view of the version. Also needs `portal.document.upload` (checked in the service). */
  @Post(':id/evidence')
  @Can('portal.quotation.respond')
  add(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ) {
    return this.evidence.add(id, idempotencyKey, body);
  }
}
