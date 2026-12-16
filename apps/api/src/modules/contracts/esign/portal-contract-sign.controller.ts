import {
  RequestSigningCodeBodySchema,
  type DocumentVersionDto,
  type PortalContractDto,
  type SignatureImageUpload,
  type SigningCodeSent,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { parseContentLength } from '../../../platform/documents/documents.controller';
import { parseOr400 } from '../../approvals/approvals.controller';
import { PortalContractSignService } from './portal-contract-sign.service';

@Controller('v1/portal/contracts')
export class PortalContractSignController {
  constructor(private readonly signing: PortalContractSignService) {}

  @Post(':id/signing-code')
  @HttpCode(200)
  @Can('portal.contract.sign')
  requestCode(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<SigningCodeSent> {
    return this.signing.requestCode(id, parseOr400(RequestSigningCodeBodySchema, body ?? {}));
  }

  @Post(':id/sign')
  @HttpCode(200)
  @Can('portal.contract.sign')
  sign(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<PortalContractDto> {
    return this.signing.sign(id, body);
  }

  @Post(':id/decline')
  @HttpCode(200)
  @Can('portal.contract.sign')
  decline(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PortalContractDto> {
    return this.signing.decline(id, body);
  }

  @Post(':id/signature-image')
  @HttpCode(201)
  @Can('portal.contract.sign')
  createSignatureImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<SignatureImageUpload> {
    return this.signing.createSignatureImage(id, body);
  }

  @Put(':id/signature-image/:docId/versions/:verId/content')
  @Can('portal.contract.sign')
  receiveSignatureImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @Param('verId', ParseUUIDPipe) verId: string,
    @Headers('content-type') contentType: string | undefined,
    @Req() req: Request,
  ): Promise<DocumentVersionDto> {
    const length = parseContentLength(req.headers['content-length']);
    if (req.readableEnded) throw new UnsupportedMediaTypeException('Send raw file content');
    if (contentType?.split(';', 1)[0]?.trim().toLowerCase() !== 'image/png') {
      throw new UnsupportedMediaTypeException('Send image/png content');
    }
    return this.signing.receiveSignatureImage(id, docId, verId, req, length);
  }
}
