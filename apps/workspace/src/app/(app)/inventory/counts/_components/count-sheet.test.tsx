// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

vi.mock('../actions', () => ({
  saveCountLinesAction: vi.fn(),
}));

import { CountSheet } from './count-sheet';

const COUNT_ID = '11111111-1111-4111-8111-111111111111';
const LINE_ID = '22222222-2222-4222-8222-222222222222';
const ITEM_ID = '33333333-3333-4333-8333-333333333333';
const LOCATION_ID = '44444444-4444-4444-8444-444444444444';

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

describe('CountSheet', () => {
  it('names each counted quantity spinbutton with its item code and location', async () => {
    mounted = await mountForm(
      <CountSheet
        countId={COUNT_ID}
        idempotencyKey="key-1"
        lines={[
          {
            id: LINE_ID,
            itemId: ITEM_ID,
            itemCode: 'CAB-01',
            itemName: 'Network cable',
            tracking: 'none',
            unitCode: 'pcs',
            locationId: LOCATION_ID,
            locationCode: 'MAIN',
            batchId: null,
            batchNo: null,
            countedQuantity: null,
            countedByName: null,
            serialNos: [],
          },
        ]}
      />,
    );

    const spin = mounted.container.querySelector<HTMLInputElement>('input[role="spinbutton"]');
    expect(spin).not.toBeNull();
    const labelledBy = spin?.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    const label = labelledBy ? mounted.container.querySelector(`[id="${labelledBy}"]`) : null;
    expect(label?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Counted CAB-01 at MAIN');
    expect(spin?.hasAttribute('aria-label')).toBe(false);
  });
});
