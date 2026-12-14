// Pure check-in rules. Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/attendance/checkins/checkins.rules.test.ts
import { describe, expect, it } from 'vitest';

import {
  checkDirection,
  consentTextSha256,
  kathmanduClock,
  photoStatusFromVersion,
  resolveLocation,
  todayState,
} from './checkins.rules.js';

describe('check-in rules', () => {
  it('R1 direction, state and location rules', () => {
    expect(checkDirection(null, 'in')).toBe('ok');
    expect(checkDirection('in', 'in')).toBe('already_checked_in');
    expect(checkDirection('out', 'in')).toBe('ok');
    expect(checkDirection(null, 'out')).toBe('not_checked_in');
    expect(checkDirection('in', 'out')).toBe('ok');
    expect(checkDirection('out', 'out')).toBe('not_checked_in');

    expect(todayState(null)).toBe('not_checked_in');
    expect(todayState('in')).toBe('checked_in');
    expect(todayState('out')).toBe('checked_out');

    const captured = {
      status: 'captured' as const,
      latitude: 27.7172,
      longitude: 85.324,
      accuracyM: 12,
    };
    expect(resolveLocation(captured, false, false)).toEqual({
      status: 'not_collected',
      latitude: null,
      longitude: null,
      accuracyM: null,
    });
    expect(resolveLocation(captured, true, false)).toEqual({
      status: 'captured',
      latitude: 27.7172,
      longitude: 85.324,
      accuracyM: 12,
    });
    expect(resolveLocation({ status: 'denied' }, true, true)).toBe('location_required');
    expect(resolveLocation({ status: 'denied' }, true, false)).toEqual({
      status: 'denied',
      latitude: null,
      longitude: null,
      accuracyM: null,
    });
    expect(resolveLocation({ status: 'not_collected' }, true, false)).toEqual({
      status: 'unavailable',
      latitude: null,
      longitude: null,
      accuracyM: null,
    });
  });

  it('R2 photo status, hash and Kathmandu clock', () => {
    expect(photoStatusFromVersion(null, false, false)).toBe('pending');
    expect(photoStatusFromVersion(null, false, true)).toBe('missing');
    expect(photoStatusFromVersion({ status: 'clean' }, false, false)).toBe('clean');
    expect(photoStatusFromVersion({ status: 'infected' }, false, false)).toBe('infected');
    expect(photoStatusFromVersion({ status: 'rejected' }, false, false)).toBe('infected');
    expect(photoStatusFromVersion({ status: 'scan_failed' }, false, false)).toBe('missing');
    expect(photoStatusFromVersion({ status: 'awaiting_content' }, false, true)).toBe('missing');
    expect(photoStatusFromVersion({ status: 'quarantined' }, false, true)).toBe('pending');
    expect(photoStatusFromVersion({ status: 'clean' }, true, false)).toBe('missing');

    const hash = consentTextSha256('Terms v1');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(consentTextSha256('Terms v1'));
    expect(kathmanduClock(new Date('2026-12-07T03:15:00Z'))).toBe('09:00');
  });
});
