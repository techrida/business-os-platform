import {
  DEFAULT_CUSTOMER_DATE_FORMAT,
  DEFAULT_NUMBER_SYSTEMS,
} from '@bos/locale';
import { describe, expect, it } from 'vitest';

import type { DeliveryNoteRenderView } from './delivery-note-view';
import { deliveryNotePdfFilename } from './delivery-note-view';
import { renderDeliveryNoteHtml } from './delivery-note-html';

const view: DeliveryNoteRenderView = {
  number: 'DO-2083/84-0001',
  dispatchedOn: '2026-12-05',
  seller: { legalName: 'Seller', panVatNo: null },
  customerName: '<b>Acme</b>',
  salesOrderNumber: 'SO-0001',
  shipToLines: ['1 Main St', 'Kathmandu'],
  contact: 'Receiver · +977-9800000000',
  carrierNote: 'Truck 12',
  lines: [
    {
      lineNo: 1,
      itemCode: 'CAB',
      itemName: 'Cable',
      description: 'Copper cable',
      quantity: '2',
      unitCode: 'EA',
      batchNo: 'B-1',
      serialNos: [],
      warrantyUntil: null,
    },
    {
      lineNo: 2,
      itemCode: 'LAP',
      itemName: 'Laptop',
      description: 'Laptop model',
      quantity: '2',
      unitCode: 'EA',
      batchNo: null,
      serialNos: ['SN-1', 'SN-2'],
      warrantyUntil: '2027-12-05',
    },
  ],
};

describe('delivery note PDF', () => {
  it('prints lines, serials and warranty, and escapes text without prices', () => {
    const html = renderDeliveryNoteHtml(view, {
      numberSystems: DEFAULT_NUMBER_SYSTEMS,
      dateFormat: DEFAULT_CUSTOMER_DATE_FORMAT,
      logoDataUrl: null,
    });
    expect(html).toContain('Delivery note');
    expect(html).toContain(view.number.replace('/', '-'));
    expect(html).toContain('SN-1');
    expect(html).toContain('SN-2');
    expect(html).toContain('2027-12-05');
    expect(html).toContain('Received by');
    expect(html).toContain('Signature');
    expect(html).toContain('&lt;b&gt;Acme&lt;/b&gt;');
    expect(html).not.toContain('<b>Acme');
    expect(html).not.toContain('NPR');
    expect(html).not.toContain('Cost');
    expect(deliveryNotePdfFilename(view.number)).toBe('DO-2083-84-0001.pdf');
  });
});
