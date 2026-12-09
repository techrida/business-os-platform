import { describe, expect, it } from 'vitest';

import { WorkSummaryDtoSchema } from './me.js';

const ref = {
  id: '0190a6b2-0000-7000-8000-000000000001',
  employeeNo: 'E-001',
  displayName: 'Anita Break',
  userId: '0190a6b2-0000-7000-8000-000000000002',
};

describe('WorkSummaryDtoSchema (P7, H10)', () => {
  it('a work summary parses with a team block and with team null', () => {
    expect(
      WorkSummaryDtoSchema.safeParse({ employeeId: null, tiles: [], team: null }).success,
    ).toBe(true);
    const team = { awayToday: [{ employee: ref, label: 'On leave' }], approvalsWaiting: 2 };
    expect(WorkSummaryDtoSchema.safeParse({ employeeId: ref.id, tiles: [], team }).success).toBe(
      true,
    );
    expect(
      WorkSummaryDtoSchema.safeParse({
        employeeId: ref.id,
        tiles: [],
        team: { ...team, approvalsWaiting: -1 },
      }).success,
    ).toBe(false);
  });
});
