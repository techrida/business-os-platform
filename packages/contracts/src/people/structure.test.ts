// Structure contracts (P7 unit H03): the line-manager answer. The enum parity with @bos/db (C1) lives in
// apps/api/src/modules/employees/structure/structure.enums.test.ts, because @bos/contracts does not depend on @bos/db.
import { describe, expect, it } from 'vitest';

import { LINE_MANAGER_SOURCES, LineManagerDtoSchema } from './structure.js';

describe('structure contracts', () => {
  it('C2 LineManagerDtoSchema accepts the three sources and refuses a missing on', () => {
    const manager = {
      id: '0b9f6c1e-3d4a-4f6b-9a1c-2e5d7f8a9b01',
      employeeNo: 'E-0001',
      displayName: 'Rich Moneyworth',
      userId: '0b9f6c1e-3d4a-4f6b-9a1c-2e5d7f8a9b02',
    };
    const samples = {
      manager: { userId: manager.userId, source: 'manager', manager, on: '2026-12-06' },
      department_head: {
        userId: manager.userId,
        source: 'department_head',
        manager: null,
        on: '2026-12-06',
      },
      none: { userId: null, source: 'none', manager: null, on: '2026-12-06' },
    };
    for (const source of LINE_MANAGER_SOURCES) {
      expect(LineManagerDtoSchema.safeParse(samples[source]).success, source).toBe(true);
    }
    const { on: _on, ...withoutOn } = samples.none;
    expect(LineManagerDtoSchema.safeParse(withoutOn).success).toBe(false);
    expect(LineManagerDtoSchema.safeParse({ ...samples.none, source: 'hr' }).success).toBe(false);
  });
});
