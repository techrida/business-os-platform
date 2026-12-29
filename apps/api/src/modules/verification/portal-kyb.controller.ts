import {
  CreateDocumentBodySchema,
  type PortalKybResponse,
  type PortalKybUploadResponse,
} from '@bos/contracts';
import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { parseContentLength } from '../../platform/documents/documents.controller';
import { contentDisposition } from '../../platform/documents/files.controller';
import { parseOr400 } from '../approvals/approvals.controller';
import { PortalKybService } from './portal-kyb.service';
import { PortalKybUploadQuerySchema } from './portal-kyb.types';

function singleHeader(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
}

function fileNameOf(header: string | undefined): string {
  let decoded: string | undefined;
  try {
    decoded = header === undefined || header === '' ? undefined : decodeURIComponent(header);
  } catch {
    decoded = undefined;
  }
  if (
    decoded === undefined ||
    !CreateDocumentBodySchema.shape.filename.safeParse(decoded).success
  ) {
    throw new BadRequestException({
      code: 'bad_request',
      message: 'Header x-file-name must be a percent-encoded file name without path separators',
    });
  }
  return decoded;
}

@Controller('v1/portal/kyb')
export class PortalKybController {
  constructor(private readonly kyb: PortalKybService) {}

  @Get()
  @Can('portal.users.manage')
  get(): Promise<PortalKybResponse> {
    return this.kyb.get();
  }

  @Get('documents/:documentId/file')
  @Can('portal.users.manage')
  async file(
    @Param('documentId') documentId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.kyb.file(documentId);
    res.set({
      'Content-Type': file.mime,
      'Content-Disposition': contentDisposition(file.filename),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
      'Content-Length': String(file.size),
    });
    return new StreamableFile(file.stream);
  }

  @Post('documents')
  @Can('portal.users.manage')
  upload(@Query() query: unknown, @Req() req: Request): Promise<PortalKybUploadResponse> {
    const { docType } = parseOr400(PortalKybUploadQuerySchema, query);
    const filename = fileNameOf(singleHeader(req, 'x-file-name'));
    const sizeBytes = parseContentLength(req.headers['content-length']);
    if (req.readableEnded) {
      throw new UnsupportedMediaTypeException(
        'Send the file with its own Content-Type (for example application/pdf), not as JSON or a form',
      );
    }
    return this.kyb.upload({
      docType,
      filename,
      contentType: singleHeader(req, 'content-type') ?? '',
      sizeBytes,
      stream: req,
    });
  }
}
