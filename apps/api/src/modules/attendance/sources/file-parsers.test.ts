import { readFileSync } from 'node:fs';

import { ATTENDANCE_IMPORT_FORMATS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { AttendanceFileUnreadableError, type AttendanceSource } from './attendance-source';
import {
  FILE_PARSERS,
  csvBasicSource,
  parseWallOrIso,
  safeRawLine,
  zkAttlogSource,
} from './file-parsers';

const NOW = new Date('2026-12-07T06:00:00Z');
const DEVICE = { serialNo: 'SN-1' };
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

describe('the device file parsers', () => {
  it('P1 the ZKTeco fixture gives four punches and the right errors', () => {
    const parsed = zkAttlogSource.parse(fixture('zk-attlog.dat'), DEVICE, NOW);

    expect(parsed.punches.map((punch) => punch.lineNo)).toEqual([1, 2, 3, 8]);
    const first = parsed.punches[0]!;
    expect(first.punchedAt.toISOString()).toBe('2026-12-04T03:16:13.000Z');
    expect(first.verifyMode).toBe('1');
    expect(first.punchType).toBe('0');
    expect(parsed.punches[3]!.punchType).toBeNull();
    expect(parsed.errors.map(({ lineNo, errorCode }) => ({ lineNo, errorCode }))).toEqual([
      { lineNo: 5, errorCode: 'bad_timestamp' },
      { lineNo: 6, errorCode: 'future_time' },
      { lineNo: 7, errorCode: 'bad_format' },
    ]);
    expect(parsed.errors.map((error) => error.rawLine)).toEqual([
      '103\t2026-02-30 09:00:00\t1\t0',
      '104\t2026-12-09 09:00:00\t1\t0',
      'bad line',
    ]);
  });

  it('P2 the CSV fixture reads offsets, wall time and the serial column', () => {
    const parsed = csvBasicSource.parse(fixture('csv-basic.csv'), DEVICE, NOW);

    expect(parsed.punches.map((punch) => [punch.lineNo, punch.punchedAt.toISOString()])).toEqual([
      [2, '2026-12-04T03:15:00.000Z'],
      [3, '2026-12-04T03:15:00.000Z'],
    ]);
    expect(parsed.punches[1]!.punchType).toBeNull();
    expect(parsed.errors.map(({ lineNo, errorCode }) => ({ lineNo, errorCode }))).toEqual([
      { lineNo: 4, errorCode: 'unknown_device' },
      { lineNo: 5, errorCode: 'bad_format' },
      { lineNo: 6, errorCode: 'bad_timestamp' },
    ]);
  });

  it('P3 unreadable files throw AttendanceFileUnreadableError', () => {
    const cases: { name: string; source: AttendanceSource; bytes: Buffer; message: string }[] = [
      {
        name: 'not UTF-8',
        source: zkAttlogSource,
        bytes: Buffer.from([0xff, 0xfe, 0x00]),
        message: 'The file is not UTF-8 text. Export it again from the device.',
      },
      {
        name: 'empty',
        source: zkAttlogSource,
        bytes: Buffer.from(''),
        message: 'The file is empty.',
      },
      {
        name: 'NUL in ZKTeco file',
        source: zkAttlogSource,
        bytes: Buffer.from('101\t2026-12-04 09:00:00\u0000\t1\t0'),
        message: 'The file contains an unsupported NUL character.',
      },
      {
        name: 'NUL in CSV file',
        source: csvBasicSource,
        bytes: Buffer.from(
          'device_user_id,punched_at,punch_type,verify_mode\n101,2026-12-04 09:00,0,1\u0000',
        ),
        message: 'The file contains an unsupported NUL character.',
      },
      {
        name: 'only blank lines',
        source: zkAttlogSource,
        bytes: Buffer.from('\n\n'),
        message: 'The file is empty.',
      },
      {
        name: 'too many lines',
        source: zkAttlogSource,
        bytes: Buffer.from(
          Array.from({ length: 20_001 }, () => '1\t2026-12-04 09:00:00').join('\n'),
        ),
        message: 'The file has more than 20000 lines. Split it and upload the parts one by one.',
      },
      {
        name: 'wrong CSV header',
        source: csvBasicSource,
        bytes: Buffer.from('id,time\n1,2'),
        message:
          'The first line must be the header device_user_id,punched_at,punch_type,verify_mode (and optionally device_serial).',
      },
      {
        name: 'no tab-separated field',
        source: zkAttlogSource,
        bytes: Buffer.from('101 2026-12-04 09:00:00'),
        message:
          'This does not look like a ZKTeco attendance log: no line has tab-separated fields.',
      },
    ];

    for (const { name, source, bytes, message } of cases) {
      let thrown: unknown;
      try {
        source.parse(bytes, DEVICE, NOW);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, name).toBeInstanceOf(AttendanceFileUnreadableError);
      expect((thrown as Error).message, name).toBe(message);
    }
  });

  it('P4 a byte-order mark and CRLF line ends are accepted', () => {
    const parsed = zkAttlogSource.parse(
      Buffer.from('\uFEFF101\t2026-12-04 09:00:00\r\n'),
      DEVICE,
      NOW,
    );

    expect(parsed.punches).toHaveLength(1);
    expect(parsed.punches[0]!.deviceUserId).toBe('101');
    expect(parsed.punches[0]!.lineNo).toBe(1);
  });

  it('P7 stored error excerpts never split an astral character at the 500-unit boundary', () => {
    const excerpt = safeRawLine(`${'x'.repeat(499)}😀tail`);
    expect(excerpt).toBe('x'.repeat(499));
    expect(excerpt.length).toBeLessThanOrEqual(500);
    expect(excerpt.charCodeAt(excerpt.length - 1)).not.toBeGreaterThanOrEqual(0xd800);
  });

  it('P5 parseWallOrIso refuses impossible dates and keeps offsets', () => {
    expect(parseWallOrIso('2026-12-04 09:00')?.toISOString()).toBe('2026-12-04T03:15:00.000Z');
    expect(parseWallOrIso('2026-12-04T09:00:00Z')?.toISOString()).toBe('2026-12-04T09:00:00.000Z');
    expect(parseWallOrIso('2026-12-04 09:00-03:00')?.toISOString()).toBe(
      '2026-12-04T12:00:00.000Z',
    );
    expect(parseWallOrIso('2026-02-29 09:00')).toBeNull();
    expect(parseWallOrIso('2026-12-04 25:00')).toBeNull();
    expect(parseWallOrIso('04/12/2026 09:00')).toBeNull();
  });

  it('P6 FILE_PARSERS has one parser per format key', () => {
    expect(Object.keys(FILE_PARSERS).sort()).toEqual([...ATTENDANCE_IMPORT_FORMATS].sort());
    for (const [key, source] of Object.entries(FILE_PARSERS)) expect(source.format).toBe(key);
  });
});
