// The payment reminder contracts (unit C25): step keys, the manual send body and the reminder log entry.
import { describe, expect, it } from 'vitest';

import {
  InvoiceReminderDtoSchema,
  ReminderPreviewSchema,
  reminderStepKey,
  SendReminderBodySchema,
} from './index.js';

describe('reminder contracts', () => {
  it('step keys', () => {
    expect(reminderStepKey(-3)).toBe('before_3');
    expect(reminderStepKey(0)).toBe('on_due');
    expect(reminderStepKey(7)).toBe('after_7');
    expect(reminderStepKey(-60)).toBe('before_60');
    expect(reminderStepKey(365)).toBe('after_365');
  });

  it('send body', () => {
    expect(SendReminderBodySchema.safeParse({}).success).toBe(true);
    expect(
      SendReminderBodySchema.safeParse({ overrideReason: 'Customer asked for a copy' }).success,
    ).toBe(true);
    expect(SendReminderBodySchema.safeParse({ overrideReason: 'x'.repeat(1001) }).success).toBe(
      false,
    );
    expect(SendReminderBodySchema.safeParse({ overrideReason: '   ' }).success).toBe(false);
    expect(SendReminderBodySchema.safeParse({ other: 1 }).success).toBe(false);
  });
});
