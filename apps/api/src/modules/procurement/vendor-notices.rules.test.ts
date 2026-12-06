import { describe, expect, it } from 'vitest';

import { kathmanduDeadline, noticeFromRows, recipientKey } from './vendor-notices.rules';

describe('vendor notice rules', () => {
  it('writes the deadline in Kathmandu time', () => {
    expect(kathmanduDeadline(new Date('2026-12-15T11:15:00Z'))).toBe('2026-12-15 17:00');
  });

  it('names a portal user and a primary contact apart', () => {
    expect(recipientKey('a@x.test', false)).toBe('user:a@x.test');
    expect(recipientKey('a@x.test', true)).toBe('contact:a@x.test');
  });

  it('no rows is never sent, and says whether the switch is off', () => {
    expect(noticeFromRows('procurement.rfq_invited', [], false)).toEqual({
      template: 'procurement.rfq_invited',
      sentAt: null,
      recipientCount: 0,
      usedPrimaryContact: false,
      switchedOff: true,
    });
  });

  it('counts the newest batch only', () => {
    const d1 = '2026-12-15T11:15:00.000Z';
    const d2 = '2026-12-20T11:15:00.000Z';
    const first = new Date('2026-12-10T08:00:00.000Z');
    const second = new Date('2026-12-12T08:00:00.000Z');
    const notice = noticeFromRows(
      'procurement.rfq_invited',
      [
        { dedupeKey: `rfq:r:invited:v:${d1}:user:a`, createdAt: first },
        { dedupeKey: `rfq:r:invited:v:${d1}:user:b`, createdAt: first },
        { dedupeKey: `rfq:r:invited:v:${d2}:user:a`, createdAt: second },
      ],
      true,
    );
    expect(notice).toEqual({
      template: 'procurement.rfq_invited',
      sentAt: second.toISOString(),
      recipientCount: 1,
      usedPrimaryContact: false,
      switchedOff: false,
    });
  });

  it('marks a batch sent to the primary contact', () => {
    const notice = noticeFromRows(
      'procurement.po_issued',
      [
        {
          dedupeKey: 'purchase_order:p:issued_email:1:contact:c@x.test',
          createdAt: new Date('2026-12-10T08:00:00.000Z'),
        },
      ],
      true,
    );
    expect(notice.usedPrimaryContact).toBe(true);
    expect(notice.recipientCount).toBe(1);
  });
});
