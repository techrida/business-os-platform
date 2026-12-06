// HTTP routes of the vendor's delivery notices (P7 unit S08), under /v1/portal/vendor. Thin on purpose: every rule is
// in VendorDeliveryNoticesService, which refuses any caller that is not a vendor with a party and answers one 404 for
// anything not the caller's. A file is two steps, as on the inbox routes: POST `.../files` declares it, then a raw PUT
// of the bytes. Writes need an Idempotency-Key. `files` and `order-lines/...` are declared before `:id/withdraw`.
import type {
  DocumentVersionDto,
  VendorDeliveryNoticeView,
  VendorDeliveryOrderLines,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { requestTx } from '../../../platform/db/tx';
import { parseContentLength } from '../../../platform/documents/documents.controller';
import { setTotalCount } from '../../../platform/list';
import { requireIdempotencyKey } from '../../customers/customers.types';
import type { CreatedPortalFile } from '../inbox/portal-vendor-inbox.service';
import { VendorDeliveryNoticesService } from './vendor-delivery-notices.service';

/** The request stream, refused when a body parser already consumed it (the file was sent as JSON or a form). */
function rawBody(req: Request): { src: Request; length: number } {
  const length = parseContentLength(req.headers['content-length']);
  if (req.readableEnded) {
    throw new UnsupportedMediaTypeException(
      'Send the file with its own Content-Type (for example application/pdf), not as JSON or a form',
    );
  }
  return { src: req, length };
}

@Controller('v1/portal/vendor')
export class PortalVendorDeliveryNoticesController {
  constructor(private readonly notices: VendorDeliveryNoticesService) {}

  /** `{filename, declaredMime, sizeBytes}` → `{documentId, versionId, uploadPath}` owned by the caller's party. */
  @Post('delivery-notices/files')
  @Can('portal.vendor.submit')
  createFile(@Body() body: unknown): Promise<CreatedPortalFile> {
    return this.notices.createFile(requestTx(), body);
  }

  @Put('delivery-notices/files/:docId/versions/:verId/content')
  @Can('portal.vendor.submit')
  uploadFile(
    @Param('docId') docId: string,
    @Param('verId') verId: string,
    @Req() req: Request,
  ): Promise<DocumentVersionDto> {
    const { src, length } = rawBody(req);
    return this.notices.receiveFile(requestTx(), docId, verId, src, length);
  }

  /** The open lines of one of the caller's open purchase orders, for the notice form. */
  @Get('delivery-notices/order-lines/:purchaseOrderId')
  @Can('portal.vendor.submit')
  orderLines(@Param('purchaseOrderId') purchaseOrderId: string): Promise<VendorDeliveryOrderLines> {
    return this.notices.orderLines(requestTx(), purchaseOrderId);
  }

  /** CreateVendorDeliveryNoticeBody → 201 with the notice as the vendor sees it. */
  @Post('delivery-notices')
  @Can('portal.vendor.submit')
  submit(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<VendorDeliveryNoticeView> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.notices.submit(requestTx(), body, key);
  }

  /** The caller's notices, newest first; X-Total-Count is the number of all matches. */
  @Get('delivery-notices')
  @Can('portal.vendor.read')
  list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VendorDeliveryNoticeView[]> {
    return this.notices.listForVendor(requestTx(), query).then(({ rows, total }) => {
      setTotalCount(res, total);
      return rows;
    });
  }

  @Post('delivery-notices/:id/withdraw')
  @HttpCode(200)
  @Can('portal.vendor.submit')
  withdraw(
    @Param('id') id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<VendorDeliveryNoticeView> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.notices.withdraw(requestTx(), id, key);
  }
}
