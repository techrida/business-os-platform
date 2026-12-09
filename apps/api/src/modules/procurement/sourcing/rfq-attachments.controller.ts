// HTTP routes of the files shared with an RFQ's invited vendors (unit S03). Thin on purpose: parsing here (the body
// is the contract of supply/rfq-attachments.ts), every rule in RfqAttachmentsService. Every write needs an
// Idempotency-Key. The route-level grant is procurement.sourcing; another entity's RFQ is a 404.
import { LinkRfqFileBodySchema, type RfqAttachmentView } from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { RfqAttachmentsService } from './rfq-attachments.service';

@Controller('v1/procurement/rfqs')
export class RfqAttachmentsController {
  constructor(private readonly attachments: RfqAttachmentsService) {}

  /** The files shared on the RFQ, oldest first. 404 for another entity's RFQ. */
  @Get(':id/attachments')
  @Can('procurement.sourcing')
  list(@Param('id', ParseUUIDPipe) id: string): Promise<RfqAttachmentView[]> {
    return this.attachments.list(id);
  }

  /**
   * 201 with the shared file: a document uploaded with owner type `rfq` and this id, or a file of the RFQ's request
   * marked "Share with vendors". 409 invalid_transition unless the RFQ is open.
   */
  @Post(':id/attachments')
  @Can('procurement.sourcing')
  link(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<RfqAttachmentView> {
    const idempotencyKey = requireIdempotencyKey(key);
    return this.attachments.link(id, parseOr400(LinkRfqFileBodySchema, body), idempotencyKey);
  }

  /** Un-shares one file; a file uploaded on the RFQ is removed too, a request file stays on the request. */
  @Delete(':id/attachments/:attachmentId')
  @Can('procurement.sourcing')
  @HttpCode(204)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<void> {
    const idempotencyKey = requireIdempotencyKey(key);
    return this.attachments.remove(id, attachmentId, idempotencyKey);
  }
}
