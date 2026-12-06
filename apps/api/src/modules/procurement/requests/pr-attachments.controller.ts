// HTTP routes of the files of a purchase request (unit S01). Thin on purpose: parsing here (the bodies are the
// contracts of supply/pr-attachments.ts), every rule in PurchaseRequestAttachmentsService. Every write needs an
// Idempotency-Key. Route-level grants are procurement.pr.read (list) and procurement.pr.create (writes); the
// service then checks the request and answers 404 for another entity's or another requester's request.
import {
  LinkPurchaseRequestFileBodySchema,
  UpdatePurchaseRequestAttachmentBodySchema,
  type PurchaseRequestAttachmentView,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { PurchaseRequestAttachmentsService } from './pr-attachments.service';

@Controller('v1/procurement/purchase-requests')
export class PurchaseRequestAttachmentsController {
  constructor(private readonly attachments: PurchaseRequestAttachmentsService) {}

  /** The files of the request, oldest first. 404 outside the caller's entity or scope. */
  @Get(':id/attachments')
  @Can('procurement.pr.read')
  list(@Param('id', ParseUUIDPipe) id: string): Promise<PurchaseRequestAttachmentView[]> {
    return this.attachments.list(id);
  }

  /** 201 with the linked file. The document was uploaded first with owner type `purchase_request` and this id. */
  @Post(':id/attachments')
  @Can('procurement.pr.create')
  link(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PurchaseRequestAttachmentView> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.attachments.link(id, parseOr400(LinkPurchaseRequestFileBodySchema, body), key);
  }

  /** Changes the marks of one file. */
  @Patch(':id/attachments/:attachmentId')
  @Can('procurement.pr.create')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PurchaseRequestAttachmentView> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.attachments.update(
      id,
      attachmentId,
      parseOr400(UpdatePurchaseRequestAttachmentBodySchema, body),
      key,
    );
  }

  /** Removes the file from the request and soft-removes its document. */
  @Delete(':id/attachments/:attachmentId')
  @Can('procurement.pr.create')
  @HttpCode(204)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<void> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.attachments.remove(id, attachmentId, key);
  }
}
