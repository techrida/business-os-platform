import type { SignedLinkDto } from '@bos/contracts';
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import { Can } from '../../../../platform/authz/decorators';
import { DeliveryNoteDocumentService } from './delivery-note-document.service';

@Controller('v1/inventory/delivery-orders')
export class DeliveryNoteDocumentController {
  constructor(private readonly documents: DeliveryNoteDocumentService) {}

  @Get(':id/pdf')
  @Can('inventory.stock.read')
  link(@Param('id', ParseUUIDPipe) id: string): Promise<SignedLinkDto> {
    return this.documents.link(id);
  }

  @Post(':id/pdf/retry')
  @HttpCode(202)
  @Can('inventory.delivery.dispatch')
  retry(@Param('id', ParseUUIDPipe) id: string): Promise<{ state: 'queued' }> {
    return this.documents.retry(id);
  }
}
