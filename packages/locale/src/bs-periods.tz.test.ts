// Inner file of bs-periods.matrix.test.ts: it only runs when that parent re-launches vitest with TZ set.
import { describe, expect, it } from 'vitest';
import { bsToAd } from './dates.js';

function noon(iso: string): Date {
  return new Date(`${iso}T12:00:00+05:45`);
}

function dayAfter(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) throw new Error(`not YYYY-MM-DD: ${iso}`);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

describe.skipIf(!process.env['LOCALE_TZ_RUN'])(
  `BS-to-AD helpers and fiscal periods under TZ=${process.env['TZ']}`,
  () => {
    it('really runs in the requested zone (otherwise every run would silently be UTC)', () => {
      const offset = new Date(2025, 0, 1).getTimezoneOffset();
      expect([0, -345, 300]).toContain(offset);
      const expected = { UTC: 0, 'Asia/Kathmandu': -345, 'America/New_York': 300 }[
        process.env['TZ'] ?? ''
      ];
      expect(offset).toBe(expected);
    });

    describe("bsToAd converts the repository's known BS dates", () => {
      it.each([
        [2082, 1, 1, '2025-04-14'],
        [2081, 1, 1, '2024-04-13'],
        [2082, 4, 1, '2025-07-17'],
        [2082, 3, 32, '2025-07-16'],
        [2083, 7, 23, '2026-11-09'],
      ])('BS %i-%i-%i is %s', (year, month, day, ad) => {
        expect(bsToAd({ year, month, day })).toBe(ad);
      });
    });
  },
);
