// Inventory adjustment and count uploads use their owner policies. Those policies check the requester's
// inventory grant, so the generic documents.upload route would reject their intended users at its outer guard.
import {
  CreateDocumentBodySchema,
  MAX_UPLOAD_BYTES,
  type DocumentVersionDto,
} from '@bos/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  NotFoundException,
  Param,
  PayloadTooLargeException,
  Post,
  Put,
  Req,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';

import { AnyAuthenticated } from '../authz/decorators';
import { DB, type Db } from '../db/db.module';
import { requestTx, withTx } from '../db/tx';
import { DocumentsService } from './documents.service';
import { parseContentLength } from './documents.controller';

const Id = z.guid();
const FileSchema = CreateDocumentBodySchema.pick({
  filename: true,
  declaredMime: true,
  sizeBytes: true,
});
type InventoryOwner = 'adjustments' | 'counts';
const OWNER_TYPE: Record<InventoryOwner, 'stock_adjustment' | 'stock_count'> = {
  adjustments: 'stock_adjustment',
  counts: 'stock_count',
};

@Controller('v1/inventory')
export class InventoryOwnerDocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    @Inject(DB) private readonly db: Db,
  ) {}

  @Post('adjustments/:id/evidence')
  @AnyAuthenticated()
  createAdjustmentFile(
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    return this.create('adjustments', id, body);
  }

  @Post('counts/:id/evidence')
  @AnyAuthenticated()
  createCountFile(
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    return this.create('counts', id, body);
  }

  @Put('adjustments/:id/evidence/:documentId/versions/:versionId/content')
  @AnyAuthenticated()
  uploadAdjustmentFile(
    @Param('id') id: string,
    @Param('documentId') documentId: string,
    @Param('versionId') versionId: string,
    @Req() req: Request,
  ): Promise<DocumentVersionDto> {
    return this.upload('adjustments', id, documentId, versionId, req);
  }

  @Put('counts/:id/evidence/:documentId/versions/:versionId/content')
  @AnyAuthenticated()
  uploadCountFile(
    @Param('id') id: string,
    @Param('documentId') documentId: string,
    @Param('versionId') versionId: string,
    @Req() req: Request,
  ): Promise<DocumentVersionDto> {
    return this.upload('counts', id, documentId, versionId, req);
  }

  private async create(
    owner: InventoryOwner,
    id: string,
    body: unknown,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    if (!Id.safeParse(id).success) throw new BadRequestException('id must be a UUID');
    const parsed = FileSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid inventory file');
    const { scope, actor } = requestTx();
    const created = await withTx(this.db, scope, actor, (tx) =>
      this.documents.createFromRequest(tx, {
        ...parsed.data,
        ownerType: OWNER_TYPE[owner],
        ownerId: id,
      }),
    );
    return {
      ...created,
      uploadPath: `/v1/inventory/${owner}/${id}/evidence/${created.documentId}/versions/${created.versionId}/content`,
    };
  }

  private async upload(
    owner: InventoryOwner,
    id: string,
    documentId: string,
    versionId: string,
    req: Request,
  ): Promise<DocumentVersionDto> {
    if (![id, documentId, versionId].every((value) => Id.safeParse(value).success)) {
      throw new BadRequestException('Inventory file ids must be UUIDs');
    }
    const { scope } = requestTx();
    const owned = await this.documents.getOwnedBy(
      scope,
      { ownerType: OWNER_TYPE[owner], ownerId: id },
      documentId,
    );
    if (owned === null) throw new NotFoundException('Inventory file not found');
    const length = parseContentLength(req.headers['content-length']);
    if (length === 0) throw new BadRequestException('That file is empty');
    if (length > MAX_UPLOAD_BYTES) {
      throw new PayloadTooLargeException('That file is larger than 25 MB');
    }
    if (req.readableEnded) {
      throw new UnsupportedMediaTypeException(
        'Send the file with its own Content-Type, not as JSON or a form',
      );
    }
    return this.documents.receiveContent(versionId, req, length, { documentId });
  }
}
