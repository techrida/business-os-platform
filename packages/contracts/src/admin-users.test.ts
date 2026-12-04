import { describe, expect, it } from 'vitest';

import { AdminUsersSummarySchema } from './admin-users.js';

const SUMMARY = {
  total: 1,
  active: 1,
  invited: 0,
  deactivated: 0,
  departments: [],
  canSendPasswordReset: true,
};

describe('AdminUsersSummarySchema canResetTwoStep (PROD-U36)', () => {
  it('keeps canResetTwoStep, and accepts a summary from an older API without it', () => {
    expect(AdminUsersSummarySchema.parse({ ...SUMMARY, canResetTwoStep: true })).toMatchObject({
      canResetTwoStep: true,
    });
    expect(AdminUsersSummarySchema.parse(SUMMARY).canResetTwoStep).toBeUndefined();
  });

  it('refuses a canResetTwoStep that is not a boolean', () => {
    expect(AdminUsersSummarySchema.safeParse({ ...SUMMARY, canResetTwoStep: 'yes' }).success).toBe(
      false,
    );
  });
});
