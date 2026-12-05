// Inner file of bs-periods.matrix.test.ts: it only runs when that parent re-launches vitest with TZ set.
import { describe, expect, it } from 'vitest';
import {
  bsMonthOfDay,
  bsMonthRange,
  bsToAd,
  bsYearRange,
  daysInBsMonth,
} from './dates.js';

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

    describe('bsMonthOfDay names the BS year and month of an AD day', () => {
      it.each([
        ['2025-04-14', 2082, 1],
        ['2024-04-13', 2081, 1],
        ['2025-07-17', 2082, 4],
        ['2025-07-16', 2082, 3],
        ['2026-11-09', 2083, 7],
        ['2026-04-20', 2083, 1],
        ['2026-05-20', 2083, 2],
        ['2026-06-20', 2083, 3],
        ['2026-07-25', 2083, 4],
        ['2026-08-25', 2083, 5],
        ['2026-09-25', 2083, 6],
        ['2026-10-25', 2083, 7],
        ['2026-11-25', 2083, 8],
        ['2026-12-25', 2083, 9],
        ['2027-01-25', 2083, 10],
        ['2027-02-20', 2083, 11],
        ['2027-03-25', 2083, 12],
      ])('%s is in BS %i month %i', (ad, bsYear, bsMonth) => {
        expect(bsMonthOfDay(ad)).toEqual({ bsYear, bsMonth });
      });
    });

    describe('daysInBsMonth reads the month length', () => {
      it('BS 2082 Asar has 32 days', () => {
        expect(daysInBsMonth(2082, 3)).toBe(32);
      });

      it('BS year 2081 has 366 days', () => {
        let total = 0;
        for (let m = 1; m <= 12; m++) total += daysInBsMonth(2081, m);
        expect(total).toBe(366);
      });

      it('BS 2082 months 1 to 3 have 94 days together', () => {
        expect(daysInBsMonth(2082, 1) + daysInBsMonth(2082, 2) + daysInBsMonth(2082, 3)).toBe(94);
      });
    });

    describe('bsMonthRange gives the first and last AD day of a BS month', () => {
      it('matches the known first and last days', () => {
        expect(bsMonthRange(2082, 4).start).toBe('2025-07-17');
        expect(bsMonthRange(2082, 3).end).toBe('2025-07-16');
        expect(bsMonthRange(2082, 1).start).toBe('2025-04-14');
        expect(bsMonthRange(2081, 1).start).toBe('2024-04-13');
        expect(bsMonthRange(2081, 12).end).toBe('2025-04-13');
      });
    });

    describe('bsYearRange gives the first and last AD day of a fiscal year', () => {
      it('starts on Shrawan 1 and ends on the last day of Asar', () => {
        expect(bsYearRange('2082/83').start).toBe('2025-07-17');
        expect(bsYearRange('2081/82').end).toBe('2025-07-16');
      });

      it.each([
        ['2025-07-17', '2082/83'],
        ['2025-07-16', '2081/82'],
        ['2025-04-14', '2081/82'],
        ['2026-04-01', '2082/83'],
        ['1943-08-01', '2000/01'],
        ['2026-11-09', '2083/84'],
      ])('%s lies in fiscal year %s', (ad, fiscalYear) => {
        const r = bsYearRange(fiscalYear);
        expect(r.start <= ad && ad <= r.end).toBe(true);
      });
    });
  },
);
