// C1 for src/people/attendance-checkins.ts (P7 unit H18): check-in bodies reject bad coordinates and unknown keys.
// Run with: pnpm --filter @bos/contracts exec vitest run src/people/attendance-checkins.test.ts
import { describe, expect, it } from 'vitest';

import { P7_PEOPLE_SETTINGS } from '../settings.js';
import {
  AcceptConsentBodySchema,
  CheckinPolicySchema,
  CreateCheckinBodySchema,
} from './attendance-checkins.js';

const body = {
  direction: 'in',
  clientTime: '2026-12-07T03:14:00.000Z',
  workMode: 'office',
  location: { status: 'captured', latitude: 27.7172, longitude: 85.324, accuracyM: 12 },
};

describe('attendance check-in contracts', () => {
  it('C1 check-in bodies refuse bad locations and extra keys', () => {
    const bad = [
      { ...body, location: { status: 'captured', latitude: 95, longitude: 0, accuracyM: null } },
      { ...body, location: { status: 'denied', latitude: 1 } },
      { ...body, note: 'x'.repeat(501) },
      { ...body, extra: true },
    ];
    for (const input of bad) {
      expect(CreateCheckinBodySchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
    expect(
      AcceptConsentBodySchema.safeParse({ consentVersion: 1, textSha256: 'a'.repeat(63) }).success,
    ).toBe(false);
    expect(CreateCheckinBodySchema.safeParse(body).success).toBe(true);

    const policy = { photoRequired: true, locationRequired: false };
    const settingsPolicy = P7_PEOPLE_SETTINGS['people.attendance.checkin_policy'];
    expect(CheckinPolicySchema.safeParse(policy).success).toBe(true);
    expect(settingsPolicy.safeParse(policy).success).toBe(true);
    expect(CheckinPolicySchema.safeParse({ ...policy, extra: true }).success).toBe(false);
    expect(settingsPolicy.safeParse({ ...policy, extra: true }).success).toBe(false);
  });
});
