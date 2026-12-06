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

  it('log entry', () => {
    const sample = {
      id: '0b8f2c1e-6a4d-4f2a-9c3e-1d2b3c4d5e6f',
      stepKey: 'after_7',
      dueOn: '2026-12-08',
      state: 'skipped',
      skipReason: null,
      recipients: [{ name: 'Riya Billing', emailMasked: 'r***@acme.test' }],
      sentByName: null,
      overrideReason: null,
      createdAt: '2026-12-08T06:00:00.000Z',
    };
    expect(InvoiceReminderDtoSchema.safeParse(sample).success).toBe(true);
    expect(InvoiceReminderDtoSchema.safeParse({ ...sample, skipReason: 'late' }).success).toBe(
      false,
    );
    expect(InvoiceReminderDtoSchema.safeParse({ ...sample, state: 'queued' }).success).toBe(false);
    expect(
      ReminderPreviewSchema.safeParse({ subject: 'Payment reminder', text: 'Hello' }).success,
    ).toBe(false);
  });
});
