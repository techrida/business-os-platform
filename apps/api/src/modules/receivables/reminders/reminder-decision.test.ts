// The pure reminder rules (unit C25): the eight stop rules and their order, the Kathmandu hour, Saturday, the due
// steps of an invoice and the masked email. Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/receivables/reminders/reminder-decision.test.ts
import { DEFAULT_REMINDER_RULES } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  decideReminder,
  dueSteps,
  isSaturday,
  kathmanduHour,
  maskEmail,
  type ReminderFacts,
} from './reminder-decision';

const clear: ReminderFacts = {
  switchOn: true,
  settled: false,
  openHold: false,
  openPromise: false,
  proofPending: false,
  optedOut: false,
  recipientCount: 1,
  newerStepDue: false,
};

describe('reminder decision', () => {
  it('each stop rule on its own', () => {
    expect(decideReminder(clear)).toEqual({ state: 'sent' });
    const skip = (facts: Partial<ReminderFacts>) => decideReminder({ ...clear, ...facts });
    expect(skip({ settled: true })).toEqual({ state: 'skipped', skipReason: 'settled' });
    expect(skip({ newerStepDue: true })).toEqual({ state: 'skipped', skipReason: 'superseded' });
    expect(skip({ openHold: true })).toEqual({ state: 'skipped', skipReason: 'on_hold' });
    expect(skip({ openPromise: true })).toEqual({ state: 'skipped', skipReason: 'promise_open' });
    expect(skip({ proofPending: true })).toEqual({ state: 'skipped', skipReason: 'proof_pending' });
    expect(skip({ switchOn: false })).toEqual({ state: 'skipped', skipReason: 'switched_off' });
    expect(skip({ optedOut: true })).toEqual({ state: 'skipped', skipReason: 'opted_out' });
    expect(skip({ recipientCount: 0 })).toEqual({ state: 'skipped', skipReason: 'no_recipient' });
  });

  it('stop rule order', () => {
    const reason = (facts: Partial<ReminderFacts>) => {
      const d = decideReminder({ ...clear, ...facts });
      return d.state === 'skipped' ? d.skipReason : d.state;
    };
    expect(reason({ settled: true, openHold: true })).toBe('settled');
    expect(reason({ newerStepDue: true, openHold: true })).toBe('superseded');
    expect(reason({ openHold: true, switchOn: false })).toBe('on_hold');
    expect(reason({ switchOn: false, optedOut: true })).toBe('switched_off');
    expect(reason({ optedOut: true, recipientCount: 0 })).toBe('opted_out');
  });

  it('Kathmandu hour', () => {
    expect(kathmanduHour(new Date('2026-12-08T04:14:59Z'))).toBe(9);
    expect(kathmanduHour(new Date('2026-12-08T04:15:00Z'))).toBe(10);
    expect(kathmanduHour(new Date('2026-12-08T18:15:00Z'))).toBe(0);
  });

  it('Saturday', () => {
    expect(isSaturday('2026-12-12')).toBe(true);
    expect(isSaturday('2026-12-08')).toBe(false);
  });

  it('due steps', () => {
    expect(dueSteps('2026-12-01', DEFAULT_REMINDER_RULES.steps, '2026-12-08')).toEqual([
      { stepKey: 'before_3', dueOn: '2026-11-28', createTask: false },
      { stepKey: 'after_1', dueOn: '2026-12-02', createTask: false },
      { stepKey: 'after_7', dueOn: '2026-12-08', createTask: true },
    ]);
    expect(dueSteps('2026-12-01', DEFAULT_REMINDER_RULES.steps, '2026-11-27')).toEqual([]);
    expect(dueSteps('2026-12-01', [{ offsetDays: 0, createTask: false }], '2026-12-08')).toEqual([
      { stepKey: 'on_due', dueOn: '2026-12-01', createTask: false },
    ]);
  });

  it('masked email', () => {
    expect(maskEmail('riya@acme.com')).toBe('r***@acme.com');
    expect(maskEmail('x')).toBe('***');
  });
});
