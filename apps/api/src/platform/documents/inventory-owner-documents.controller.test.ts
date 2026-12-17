import 'reflect-metadata';

import { NotFoundException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../authz/decorators';
import type { Db } from '../db/db.module';
import type { DocumentsService } from './documents.service';
import { InventoryOwnerDocumentsController } from './inventory-owner-documents.controller';

const txMocks = vi.hoisted(() => ({
  requestTx: vi.fn(),
  withTx: vi.fn(),
}));

vi.mock('../db/tx', () => ({
  requestTx: txMocks.requestTx,
  withTx: txMocks.withTx,
}));

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const DOCUMENT_ID = '22222222-2222-4222-8222-222222222222';
const VERSION_ID = '33333333-3333-4333-8333-333333333333';
const SCOPE = {
  tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  organizationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
};
const ACTOR = {
  kind: 'user' as const,
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  correlationId: 'test-correlation',
};

describe('inventory evidence upload routes', () => {
  it('uses owner-policy authorization for adjustment and count evidence uploads', () => {
    const routes = [
      ['createAdjustmentFile', 'adjustments/:id/evidence', RequestMethod.POST],
      ['createCountFile', 'counts/:id/evidence', RequestMethod.POST],
      [
        'uploadAdjustmentFile',
        'adjustments/:id/evidence/:documentId/versions/:versionId/content',
        RequestMethod.PUT,
      ],
      [
        'uploadCountFile',
        'counts/:id/evidence/:documentId/versions/:versionId/content',
        RequestMethod.PUT,
      ],
    ] as const;

    for (const [name, path, method] of routes) {
      const handler = Object.getOwnPropertyDescriptor(
        InventoryOwnerDocumentsController.prototype,
        name,
      )?.value as object;
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
      expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, handler)).toBe(true);
      expect(Reflect.getMetadata(CAN_KEY, handler)).toBeUndefined();
    }
  });

  it('returns the scoped /evidence uploadPath for adjustment and count reservations', async () => {
    txMocks.requestTx.mockReturnValue({ scope: SCOPE, actor: ACTOR });
    txMocks.withTx.mockImplementation(
      (_db: unknown, _scope: unknown, _actor: unknown, fn: (tx: unknown) => Promise<unknown>) =>
        fn({}),
    );
    const documents = {
      createFromRequest: vi.fn().mockResolvedValue({
        documentId: DOCUMENT_ID,
        versionId: VERSION_ID,
        uploadPath: `/v1/documents/${DOCUMENT_ID}/versions/${VERSION_ID}/content`,
      }),
    };
    const controller = new InventoryOwnerDocumentsController(
      documents as unknown as DocumentsService,
      {} as Db,
    );
    const body = { filename: 'evidence.pdf', declaredMime: 'application/pdf', sizeBytes: 128 };

    const adj = await controller.createAdjustmentFile(OWNER_ID, body);
    expect(adj.uploadPath).toBe(
      `/v1/inventory/adjustments/${OWNER_ID}/evidence/${DOCUMENT_ID}/versions/${VERSION_ID}/content`,
    );

    const cnt = await controller.createCountFile(OWNER_ID, body);
    expect(cnt.uploadPath).toBe(
      `/v1/inventory/counts/${OWNER_ID}/evidence/${DOCUMENT_ID}/versions/${VERSION_ID}/content`,
    );
  });

  it('answers 404 for unowned documents before checking upload headers or stream state', async () => {
    txMocks.requestTx.mockReturnValue({ scope: SCOPE, actor: ACTOR });
    const documents = {
      getOwnedBy: vi.fn().mockResolvedValue(null),
      receiveContent: vi.fn(),
    };
    const controller = new InventoryOwnerDocumentsController(
      documents as unknown as DocumentsService,
      {} as Db,
    );
    const req = { headers: {}, readableEnded: true } as unknown as Request;

    await expect(
      controller.uploadAdjustmentFile(OWNER_ID, DOCUMENT_ID, VERSION_ID, req),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(documents.receiveContent).not.toHaveBeenCalled();
  });
});
