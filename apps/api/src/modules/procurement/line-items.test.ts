// Unit tests of the item rules of a purchase line (unit S25): a retired, unbought or wrong-kind item is refused only
// when the rule applies, so a retired item a record already names stays allowed (AC-3).
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/line-items.test.ts
import { describe, expect, it } from 'vitest';

import { lineItemRefusal, type ItemLineKind, type LineItemFacts } from './line-items';

const LAP: LineItemFacts = {
  id: '00000000-0000-4000-8000-000000000001',
  code: 'LAP-01',
  name: 'Laptop 14',
  itemType: 'stock',
  tracking: 'serial',
  unitCode: 'pcs',
  status: 'active',
  isPurchased: true,
};
const OLD: LineItemFacts = {
  ...LAP,
  id: '00000000-0000-4000-8000-000000000002',
  code: 'OLD-01',
  status: 'retired',
};
const NOB: LineItemFacts = {
  ...LAP,
  id: '00000000-0000-4000-8000-000000000003',
  code: 'NOB-01',
  itemType: 'non_stock',
  tracking: 'none',
  isPurchased: false,
};
const SVC: LineItemFacts = {
  ...LAP,
  id: '00000000-0000-4000-8000-000000000004',
  code: 'SVC-01',
  itemType: 'service',
  tracking: 'none',
};

/** One row of the rule matrix: the answer is null (allowed) or the status and body of the refusal. */
const CASES: readonly {
  name: string;
  item: LineItemFacts;
  kind: ItemLineKind;
  isNew: boolean;
  status: number | null;
  body?: Record<string, unknown>;
}[] = [
  {
    name: 'a retired item on a new line is 422 item_retired',
    item: OLD,
    kind: 'goods',
    isNew: true,
    status: 422,
    body: { code: 'item_retired', message: 'Item OLD-01 is retired. Choose an active item.' },
  },
  {
    name: 'a retired item the record already names stays',
    item: OLD,
    kind: 'goods',
    isNew: false,
    status: null,
  },
  {
    name: 'a new item the catalogue does not mark as bought is 400',
    item: NOB,
    kind: 'goods',
    isNew: true,
    status: 400,
    body: {
      code: 'bad_request',
      message: 'Item NOB-01 is not marked as bought. Choose another item.',
    },
  },
  {
    name: 'a stock item on a service line is 400',
    item: LAP,
    kind: 'service',
    isNew: true,
    status: 400,
    body: { code: 'bad_request', message: 'A service line takes a service item.' },
  },
  {
    name: 'a service item on a goods line is 400',
    item: SVC,
    kind: 'goods',
    isNew: true,
    status: 400,
    body: { code: 'bad_request', message: 'A goods line takes a goods item, not a service.' },
  },
  {
    name: 'a service item on a mixed line is allowed',
    item: SVC,
    kind: 'mixed',
    isNew: true,
    status: null,
  },
];

describe('refuses retired, unbought and wrong-kind items only when the rule applies', () => {
  it.each(CASES)('$name', ({ item, kind, isNew, status, body }) => {
    const refusal = lineItemRefusal(item, kind, isNew);
    if (status === null) {
      expect(refusal).toBeNull();
      return;
    }
    expect(refusal).not.toBeNull();
    expect(refusal!.getStatus()).toBe(status);
    expect(refusal!.getResponse()).toMatchObject(body!);
  });
});
