import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../../../platform/authz/decorators';
import { DeliveryAcknowledgeController } from './delivery-acknowledge.controller';

describe('DeliveryAcknowledgeController', () => {
  it('guards acknowledgement with the acknowledgement grant', () => {
    expect(Reflect.getMetadata('path', DeliveryAcknowledgeController)).toBe(
      'v1/inventory/delivery-orders',
    );
    expect(Reflect.getMetadata('path', DeliveryAcknowledgeController.prototype.acknowledge)).toBe(
      ':id/acknowledge',
    );
    expect(Reflect.getMetadata(CAN_KEY, DeliveryAcknowledgeController.prototype.acknowledge)).toBe(
      'inventory.delivery.acknowledge',
    );
  });
});
