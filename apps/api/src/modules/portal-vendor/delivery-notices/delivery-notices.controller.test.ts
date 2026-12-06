// Route permissions of the delivery notice controllers (P7 unit S08). The service rules run on Postgres in
// vendor-delivery-notices.integration.test.ts.
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../../platform/authz/decorators';
import { PoDeliveryNoticesController } from './po-delivery-notices.controller';
import { PortalVendorDeliveryNoticesController } from './portal-vendor-delivery-notices.controller';

const portal = PortalVendorDeliveryNoticesController.prototype;

describe('delivery notice routes', () => {
  it('portal writes need portal.vendor.submit, the list portal.vendor.read, the staff read any authenticated', () => {
    const permissions = {
      createFile: Reflect.getMetadata(CAN_KEY, portal.createFile) as unknown,
      uploadFile: Reflect.getMetadata(CAN_KEY, portal.uploadFile) as unknown,
      orderLines: Reflect.getMetadata(CAN_KEY, portal.orderLines) as unknown,
      submit: Reflect.getMetadata(CAN_KEY, portal.submit) as unknown,
      list: Reflect.getMetadata(CAN_KEY, portal.list) as unknown,
      withdraw: Reflect.getMetadata(CAN_KEY, portal.withdraw) as unknown,
    };
    expect(permissions).toEqual({
      createFile: 'portal.vendor.submit',
      uploadFile: 'portal.vendor.submit',
      orderLines: 'portal.vendor.submit',
      submit: 'portal.vendor.submit',
      list: 'portal.vendor.read',
      withdraw: 'portal.vendor.submit',
    });

    const staff = PoDeliveryNoticesController.prototype.listForPurchaseOrder;
    expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, staff)).toBe(true);
    expect(Reflect.getMetadata(CAN_KEY, staff)).toBeUndefined();
  });
});
