// Inner file of bs-periods.matrix.test.ts: it only runs when that parent re-launches vitest with TZ set.
import { describe, expect, it } from 'vitest';
import {
  type BsPeriod,
  bsMonthOfDay,
  bsMonthRange,
  bsPeriodsOf,
  bsToAd,
  bsYearRange,
  daysInBsMonth,
  fiscalYearOf,
  toBs,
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

    describe('bsPeriodsOf lists the 12 months of a fiscal year, Shrawan first', () => {
      it('numbers and names the 12 periods', () => {
        const periods: BsPeriod[] = bsPeriodsOf('2083/84');
        expect(periods).toHaveLength(12);
        expect(periods.map((p) => p.periodNo)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        expect(periods.map((p) => p.bsMonth)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3]);
        expect(periods.map((p) => p.bsYear)).toEqual([
          2083, 2083, 2083, 2083, 2083, 2083, 2083, 2083, 2083, 2084, 2084, 2084,
        ]);
        expect(periods.map((p) => p.name)).toEqual([
          'Shrawan 2083',
          'Bhadra 2083',
          'Aswin 2083',
          'Kartik 2083',
          'Mangsir 2083',
          'Poush 2083',
          'Magh 2083',
          'Falgun 2083',
          'Chaitra 2083',
          'Baisakh 2084',
          'Jestha 2084',
          'Asar 2084',
        ]);
      });

      it('leaves no gap between periods and covers the whole fiscal year', () => {
        const periods: BsPeriod[] = bsPeriodsOf('2083/84');
        for (let i = 1; i < 12; i++) {
          const previous = periods[i - 1];
          expect(previous).toBeDefined();
          expect(periods[i]?.start).toBe(previous && dayAfter(previous.end));
        }
        const year = bsYearRange('2083/84');
        const first = periods[0];
        expect(first).toBeDefined();
        expect(first?.start).toBe(year.start);
        expect(periods[11]?.end).toBe(year.end);
        expect(first && toBs(noon(first.start))).toMatchObject({ year: 2083, month: 4, day: 1 });
      });

      it('puts 2026-11-09 in period 4, Kartik 2083', () => {
        const periods: BsPeriod[] = bsPeriodsOf('2083/84');
        const hits = periods.filter((p) => p.start <= '2026-11-09' && '2026-11-09' <= p.end);
        expect(hits).toHaveLength(1);
        expect(hits[0]?.periodNo).toBe(4);
        expect(hits[0]?.name).toBe('Kartik 2083');
      });

      it('starts fiscal year 2082/83 on 2025-07-17', () => {
        expect(bsPeriodsOf('2082/83')[0]?.start).toBe('2025-07-17');
      });
    });

    describe('every BS day from 2000 to 2090 round-trips through toBs', () => {
      it(
        'bsToAd then toBs gives back the same BS day',
        () => {
          const mismatches: string[] = [];
          for (let year = 2000; year <= 2090; year++) {
            for (let month = 1; month <= 12; month++) {
              const days = daysInBsMonth(year, month);
              for (let day = 1; day <= days; day++) {
                const ad = bsToAd({ year, month, day });
                const back = toBs(noon(ad));
                if (back.year !== year || back.month !== month || back.day !== day) {
                  mismatches.push(`${year}-${month}-${day} -> ${ad} -> ${back.year}-${back.month}-${back.day}`);
                }
              }
            }
          }
          expect(mismatches).toEqual([]);
        },
        60_000,
      );

      it(
        'every month has 29 to 32 days and its first and last days fall in it',
        () => {
          const mismatches: string[] = [];
          for (let year = 2000; year <= 2090; year++) {
            for (let month = 1; month <= 12; month++) {
              const days = daysInBsMonth(year, month);
              const range = bsMonthRange(year, month);
              const atStart = bsMonthOfDay(range.start);
              const atEnd = bsMonthOfDay(range.end);
              if (
                days < 29 ||
                days > 32 ||
                atStart.bsYear !== year ||
                atStart.bsMonth !== month ||
                atEnd.bsYear !== year ||
                atEnd.bsMonth !== month
              ) {
                mismatches.push(`${year}-${month}: ${days} days, ${range.start}..${range.end}`);
              }
            }
          }
          expect(mismatches).toEqual([]);
        },
        60_000,
      );

      it(
        'months touch and every fiscal year range agrees with fiscalYearOf',
        () => {
          const mismatches: string[] = [];
          for (let year = 2000; year <= 2090; year++) {
            for (let month = 1; month <= 12; month++) {
              if (year === 2090 && month === 12) continue;
              const next = month === 12 ? bsMonthRange(year + 1, 1) : bsMonthRange(year, month + 1);
              const end = bsMonthRange(year, month).end;
              if (dayAfter(end) !== next.start) {
                mismatches.push(`${year}-${month} ends ${end}, next starts ${next.start}`);
              }
            }
          }
          for (let start = 2000; start <= 2089; start++) {
            const label = `${start}/${String((start + 1) % 100).padStart(2, '0')}`;
            const r = bsYearRange(label);
            if (fiscalYearOf(noon(r.start)) !== label || fiscalYearOf(noon(r.end)) !== label) {
              mismatches.push(`${label}: ${r.start}..${r.end}`);
            }
          }
          expect(mismatches).toEqual([]);
        },
        60_000,
      );
    });

    describe('bad input throws RangeError with a clear message', () => {
      function expectRangeError(fn: () => unknown, message: string): void {
        expect(fn).toThrow(RangeError);
        expect(fn).toThrow(message);
      }

      it('refuses a day that is not in the month', () => {
        const message = 'BS day is not a day of that month';
        expectRangeError(() => bsToAd({ year: 2082, month: 3, day: 33 }), message);
        expectRangeError(() => bsToAd({ year: 2082, month: 3, day: 0 }), message);
        expectRangeError(() => bsToAd({ year: 2082, month: 3, day: 1.5 }), message);
        expect(() => bsToAd({ year: 2082, month: 3, day: 32 })).not.toThrow();
      });

      it('refuses a month that is not 1 to 12', () => {
        const message = 'BS month must be a whole number from 1 to 12';
        expectRangeError(() => bsToAd({ year: 2082, month: 13, day: 1 }), message);
        expectRangeError(() => daysInBsMonth(2082, 0), message);
        expectRangeError(() => bsMonthRange(2082, 1.5), message);
      });

      it('refuses dates outside BS 2000-2090', () => {
        const message = 'BS date out of supported range 2000–2090';
        expectRangeError(() => bsToAd({ year: 1999, month: 1, day: 1 }), message);
        expectRangeError(() => daysInBsMonth(2091, 1), message);
        expectRangeError(() => bsMonthOfDay('1900-01-01'), message);
        expectRangeError(() => bsMonthOfDay('2200-01-01'), message);
        expectRangeError(() => bsYearRange('1999/00'), message);
        expectRangeError(() => bsYearRange('2090/91'), message);
        expectRangeError(() => bsPeriodsOf('2090/91'), message);
      });

      it('refuses text that is not a calendar day', () => {
        const message = 'Not a calendar day in the form YYYY-MM-DD';
        expectRangeError(() => bsMonthOfDay('On receipt'), message);
        expectRangeError(() => bsMonthOfDay('2026-02-30'), message);
        expectRangeError(() => bsMonthOfDay('2026-2-3'), message);
      });

      it('refuses a malformed fiscal year label', () => {
        const message = 'Not a fiscal year label such as 2082/83';
        expectRangeError(() => bsYearRange('2082-83'), message);
        expectRangeError(() => bsYearRange('2082/84'), message);
        expectRangeError(() => bsYearRange('82/83'), message);
        expectRangeError(() => bsPeriodsOf(''), message);
      });
    });
  },
);
