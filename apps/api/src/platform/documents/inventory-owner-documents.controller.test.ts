import 'reflect-metadata';

import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../authz/decorators';
import { InventoryOwnerDocumentsController } from './inventory-owner-documents.controller';

describe('inventory evidence upload routes', () => {
  it('uses owner-policy authorization for adjustment and count uploads', () => {
    const routes = [
      ['createAdjustmentFile', 'adjustments/:id/files', RequestMethod.POST],
      ['createCountFile', 'counts/:id/files', RequestMethod.POST],
      [
        'uploadAdjustmentFile',
        'adjustments/:id/files/:documentId/versions/:versionId/content',
        RequestMethod.PUT,
      ],
      [
        'uploadCountFile',
        'counts/:id/files/:documentId/versions/:versionId/content',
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
});
