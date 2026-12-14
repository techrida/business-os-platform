import { describe, expect, it } from 'vitest';

import { ListReorderAlertsQuerySchema, PutReorderRuleBodySchema } from './reorder.js';

const ID = '7f1c3f2e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';

describe('reorder contracts', () => {
  it('parses rule bodies and refuses bad quantities', () => {
    const rule = {
      itemId: ID,
      warehouseId: ID,
      minQuantity: '0',
      reorderQuantity: '1',
      active: true,
    };

    expect(PutReorderRuleBodySchema.safeParse(rule).success).toBe(true);
    expect(PutReorderRuleBodySchema.safeParse({ ...rule, reorderQuantity: '0' }).success).toBe(
      false,
    );
    expect(PutReorderRuleBodySchema.safeParse({ ...rule, minQuantity: '-1' }).success).toBe(
      false,
    );
    expect(PutReorderRuleBodySchema.safeParse({ ...rule, extra: true }).success).toBe(false);

    expect(ListReorderAlertsQuerySchema.parse({})).toMatchObject({ limit: 25, offset: 0 });
    expect(ListReorderAlertsQuerySchema.parse({}).state).toBeUndefined();
  });
});
