import type { StockTransferView } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { receiveDefaults, TRANSFER_STATUS_LABEL, transferHeading } from './model';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('stock transfer page helpers', () => {
  it('labels, heading and receive defaults', () => {
    expect(TRANSFER_STATUS_LABEL.dispatched).toBe('In transit');
    expect(transferHeading({ number: null })).toBe('Draft transfer');
    const view = {
      number: 'TRF-2083-00001',
      lines: [
        { id: ID, toLocationId: OTHER },
        { id: OTHER, toLocationId: null },
      ],
    } as StockTransferView;
    expect(transferHeading(view)).toBe('Transfer TRF-2083-00001');
    expect(receiveDefaults(view)).toEqual([
      { lineId: ID, toLocationId: OTHER },
      { lineId: OTHER, toLocationId: null },
    ]);
  });
});
