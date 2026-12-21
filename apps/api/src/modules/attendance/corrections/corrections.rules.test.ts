import { describe, expect, it } from 'vitest';

import { checkCorrectionInput, type CorrectionTimesInput } from './corrections.rules';

const T = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:45`;
const now = new Date('2026-12-07T06:00:00Z');

const correction = (
  input: Partial<CorrectionTimesInput> & Pick<CorrectionTimesInput, 'workDate' | 'kind'>,
): CorrectionTimesInput => ({
  requestedIn: null,
  requestedOut: null,
  ...input,
});

describe('correction rules', () => {
  it.each([
    [
      correction({
        workDate: '2026-12-08',
        kind: 'missed_punch',
        requestedIn: T('2026-12-08', '09:15'),
      }),
      'A correction can only be for today or an earlier day.',
    ],
    [
      correction({
        workDate: '2026-12-07',
        kind: 'remote_work',
        requestedIn: T('2026-12-07', '09:15'),
      }),
      'Worked remotely and On duty elsewhere need both the start and the end time.',
    ],
    [
      correction({ workDate: '2026-12-01', kind: 'missed_punch' }),
      'Give the check-in time, the check-out time or both.',
    ],
    [
      correction({
        workDate: '2026-12-01',
        kind: 'wrong_time',
        requestedIn: T('2026-12-01', '17:00'),
        requestedOut: T('2026-12-01', '09:00'),
      }),
      'The check-out time must be after the check-in time.',
    ],
    [
      correction({
        workDate: '2026-12-01',
        kind: 'missed_punch',
        requestedIn: T('2026-11-30', '09:00'),
      }),
      'The check-in time must be on the day being corrected.',
    ],
    [
      correction({
        workDate: '2026-12-01',
        kind: 'missed_punch',
        requestedOut: T('2026-12-03', '02:00'),
      }),
      'The check-out time must be on the day being corrected or the morning after.',
    ],
    [
      correction({
        workDate: '2026-12-01',
        kind: 'missed_punch',
        requestedOut: T('2026-12-02', '02:00'),
      }),
      null,
    ],
    [
      correction({
        workDate: '2026-12-07',
        kind: 'missed_punch',
        requestedIn: T('2026-12-07', '18:00'),
      }),
      'A correction time cannot be in the future.',
    ],
    [
      correction({
        workDate: '2026-12-01',
        kind: 'missed_punch',
        requestedIn: T('2026-12-01', '09:15'),
      }),
      null,
    ],
  ])('R2 correction times follow the rules', (input, expected) => {
    expect(checkCorrectionInput(input, now)).toBe(expected);
  });
});
