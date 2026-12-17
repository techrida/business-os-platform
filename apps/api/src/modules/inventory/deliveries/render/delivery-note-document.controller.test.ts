import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../../platform/authz/decorators';
import { DeliveryNoteDocumentController } from './delivery-note-document.controller';

describe('DeliveryNoteDocumentController', () => {
  it('keeps download read-only and guards retry with dispatch permission', () => {
    const proto = DeliveryNoteDocumentController.prototype;
    expect(Reflect.getMetadata('path', DeliveryNoteDocumentController)).toBe(
      'v1/inventory/delivery-orders',
    );
    expect(Reflect.getMetadata('path', proto.link)).toBe(':id/pdf');
    expect(Reflect.getMetadata(CAN_KEY, proto.link)).toBe('inventory.stock.read');
    expect(Reflect.getMetadata('path', proto.retry)).toBe(':id/pdf/retry');
    expect(Reflect.getMetadata(CAN_KEY, proto.retry)).toBe('inventory.delivery.dispatch');
  });
});
