import type { CreateVendorDeliveryNoticeBody } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  canMove,
  deliveryNoticeDedupeKey,
  deliveryNoticeUploadPath,
  noticeProblem,
} from './vendor-delivery-notice.rules';

const LINE = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const TODAY = '2026-12-06';

const body: CreateVendorDeliveryNoticeBody = {
  purchaseOrderId: '7f8d3a52-1c4e-4b8a-9d2f-0a1b2c3d4e5f',
  vendorReference: 'CH-1',
  dispatchedOn: TODAY,
  documentIds: ['2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e'],
};

describe('vendor delivery notice rules', () => {
  it('moves only from submitted and checks the dates', () => {
    expect(canMove('submitted', 'withdrawn')).toBe(true);
    expect(canMove('submitted', 'received')).toBe(true);
    expect(canMove('received', 'withdrawn')).toBe(false);
    expect(canMove('withdrawn', 'received')).toBe(false);

    expect(noticeProblem({ ...body, dispatchedOn: '2026-12-07' }, TODAY)).toBe(
      'The dispatch date cannot be in the future',
    );
    expect(
      noticeProblem({ ...body, dispatchedOn: '2026-12-05', expectedOn: '2026-12-04' }, TODAY),
    ).toBe('The expected date cannot be before the dispatch date');
    expect(
      noticeProblem(
        {
          ...body,
          lines: [
            { poLineId: LINE, quantity: '1' },
            { poLineId: LINE, quantity: '2' },
          ],
        },
        TODAY,
      ),
    ).toBe('Each order line can appear once');
    // The link table is unique per notice and document, so a repeated file is refused before any insert.
    expect(
      noticeProblem({ ...body, documentIds: [body.documentIds[0]!, body.documentIds[0]!] }, TODAY),
    ).toBe('Each file can appear once');
    // Postgres reads a uuid in any case, so the same id in upper case is the same file.
    expect(
      noticeProblem(
        { ...body, documentIds: [body.documentIds[0]!, body.documentIds[0]!.toUpperCase()] },
        TODAY,
      ),
    ).toBe('Each file can appear once');
    expect(
      noticeProblem(
        { ...body, expectedOn: TODAY, lines: [{ poLineId: LINE, quantity: '1' }] },
        TODAY,
      ),
    ).toBeNull();
  });

  it('builds the upload path and the bell dedupe key', () => {
    expect(deliveryNoticeUploadPath('d1', 'v1')).toBe(
      '/v1/portal/vendor/delivery-notices/files/d1/versions/v1/content',
    );
    expect(deliveryNoticeDedupeKey('n1')).toBe('delivery_notice:n1:submitted');
  });
});
