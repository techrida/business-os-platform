import type { PoAcknowledgementView } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  cannotFulfilDedupeKey,
  reminderDedupeKey,
  reminderDue,
  reminderEmailDedupeKey,
  stateOf,
  toVendorAcknowledgement,
} from './po-acknowledgement.rules';

const PO_ID = '0b8f7a52-3c1d-4e2f-9a6b-5c4d3e2f1a0b';

describe('purchase order acknowledgement rules', () => {
  it('U1 the vendor copy keeps four fields', () => {
    const view: PoAcknowledgementView = {
      versionNo: 2,
      state: 'acknowledged',
      promisedOn: '2026-11-20',
      note: 'Staff note',
      acknowledgedAt: '2026-11-10T06:00:00.000Z',
      acknowledgedByName: null,
      recordedByStaffName: 'Ram Buyer',
      evidenceDocumentId: '7f1c3f2e-2a4b-4c6d-8e9f-0a1b2c3d4e5f',
      reminderSentAt: '2026-11-09T06:00:00.000Z',
    };
    expect(toVendorAcknowledgement(view)).toEqual({
      versionNo: 2,
      state: 'acknowledged',
      promisedOn: '2026-11-20',
      acknowledgedAt: '2026-11-10T06:00:00.000Z',
    });
  });

  it('U2 due after the set number of days', () => {
    const issued = new Date('2026-11-01T00:00:00Z');
    expect(reminderDue(issued, 3, new Date('2026-11-04T00:00:00Z'))).toBe(true);
    expect(reminderDue(issued, 3, new Date('2026-11-03T23:59:00Z'))).toBe(false);
  });

  it('U3 no row is awaiting', () => {
    expect(stateOf(undefined)).toBe('awaiting');
    expect(stateOf({ decision: 'cannot_fulfil' })).toBe('cannot_fulfil');
  });

  it('U4 dedupe keys', () => {
    expect(reminderDedupeKey(PO_ID, 2)).toBe(`purchase_order:${PO_ID}:ack_reminder:2`);
    expect(reminderEmailDedupeKey(PO_ID, 2, 'user:a@x.test')).toBe(
      `purchase_order:${PO_ID}:ack_reminder_email:2:user:a@x.test`,
    );
    expect(cannotFulfilDedupeKey(PO_ID, 2)).toBe(`purchase_order:${PO_ID}:cannot_fulfil:2`);
  });
});
