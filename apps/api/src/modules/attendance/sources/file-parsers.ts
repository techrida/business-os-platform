// The two file formats an attendance device export can be: a ZKTeco `attlog.dat` (tab separated) and a simple CSV with a
// fixed header. Both are pure parsers: they report a punch per readable line and an error per unreadable one, and throw
// AttendanceFileUnreadableError when the whole file cannot be read. Field order of the ZK format is not verified against a
// real device file (plan H17 decision card C-04).
import { ATTENDANCE_IMPORT_MAX_LINES, type AttendanceImportFormat } from '@bos/contracts';

import {
  AttendanceFileUnreadableError,
  type AttendanceSource,
  type ParsedFile,
  type ParsedPunch,
} from './attendance-source';

/** A punch may be at most this far ahead of the server clock before it is `future_time`. */
export const FUTURE_TOLERANCE_MS = 5 * 60_000;
export const CSV_BASIC_HEADER = [
  'device_user_id',
  'punched_at',
  'punch_type',
  'verify_mode',
] as const;

const DEVICE_USER_ID = /^[A-Za-z0-9_-]{1,40}$/;
const WALL_OR_ISO = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/;
const RAW_LINE_LIMIT = 500;

/** Keep stored excerpts within the database limit without splitting a UTF-16 surrogate pair. */
export function safeRawLine(text: string): string {
  if (text.length <= RAW_LINE_LIMIT) return text;
  const end = text.charCodeAt(RAW_LINE_LIMIT - 1);
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? RAW_LINE_LIMIT - 1 : RAW_LINE_LIMIT);
}

type PunchTimeCheck = { at: Date } | { errorCode: 'bad_timestamp' | 'future_time' };

/** The timestamp and future rules both parsers share. */
function checkPunchTime(value: string, now: Date): PunchTimeCheck {
  const at = parseWallOrIso(value);
  if (at === null) return { errorCode: 'bad_timestamp' };
  if (at.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) return { errorCode: 'future_time' };
  return { at };
}

export const zkAttlogSource: AttendanceSource = {
  format: 'zk_attlog',
  parse(bytes, _device, now) {
    const lines = splitLines(bytes);
    if (!lines.some((line) => line.text.includes('\t')))
      throw new AttendanceFileUnreadableError(
        'This does not look like a ZKTeco attendance log: no line has tab-separated fields.',
      );

    const punches: ParsedPunch[] = [];
    const errors: ParsedFile['errors'] = [];
    for (const { lineNo, text } of lines) {
      const fields = text.split('\t').map((field) => field.trim());
      const deviceUserId = fields[0] ?? '';
      if (fields.length < 2 || !DEVICE_USER_ID.test(deviceUserId)) {
        errors.push({ lineNo, rawLine: safeRawLine(text), errorCode: 'bad_format' });
        continue;
      }
      const checked = checkPunchTime(fields[1] ?? '', now);
      if ('errorCode' in checked) {
        errors.push({ lineNo, rawLine: safeRawLine(text), errorCode: checked.errorCode });
        continue;
      }
      punches.push({
        lineNo,
        deviceUserId,
        punchedAt: checked.at,
        verifyMode: fields[2] || null,
        punchType: fields[3] || null,
      });
    }
    return { punches, errors };
  },
};

export const csvBasicSource: AttendanceSource = {
  format: 'csv_basic',
  parse(bytes, device, now) {
    const lines = splitLines(bytes);
    const header = lines[0]!.text.split(',').map((cell) => cell.trim().toLowerCase());
    const baseMatches = CSV_BASIC_HEADER.every((cell, index) => header[index] === cell);
    const withSerial =
      baseMatches &&
      header.length === CSV_BASIC_HEADER.length + 1 &&
      header[CSV_BASIC_HEADER.length] === 'device_serial';
    if (!baseMatches || (header.length !== CSV_BASIC_HEADER.length && !withSerial))
      throw new AttendanceFileUnreadableError(
        'The first line must be the header device_user_id,punched_at,punch_type,verify_mode (and optionally device_serial).',
      );

    const punches: ParsedPunch[] = [];
    const errors: ParsedFile['errors'] = [];
    for (const { lineNo, text } of lines.slice(1)) {
      const badFormat = () =>
        errors.push({ lineNo, rawLine: safeRawLine(text), errorCode: 'bad_format' });
      if (text.includes('"')) {
        badFormat();
        continue;
      }
      const fields = text.split(',').map((field) => field.trim());
      const deviceUserId = fields[0] ?? '';
      if (fields.length !== header.length || !DEVICE_USER_ID.test(deviceUserId)) {
        badFormat();
        continue;
      }
      if (withSerial && fields[4] !== '' && fields[4] !== device.serialNo) {
        errors.push({ lineNo, rawLine: safeRawLine(text), errorCode: 'unknown_device' });
        continue;
      }
      const checked = checkPunchTime(fields[1] ?? '', now);
      if ('errorCode' in checked) {
        errors.push({ lineNo, rawLine: safeRawLine(text), errorCode: checked.errorCode });
        continue;
      }
      punches.push({
        lineNo,
        deviceUserId,
        punchedAt: checked.at,
        punchType: fields[2] || null,
        verifyMode: fields[3] || null,
      });
    }
    return { punches, errors };
  },
};

export const FILE_PARSERS: Readonly<Record<AttendanceImportFormat, AttendanceSource>> = {
  zk_attlog: zkAttlogSource,
  csv_basic: csvBasicSource,
};

/** Shared by both parsers; exported for tests. */
export function splitLines(bytes: Buffer): { lineNo: number; text: string }[] {
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new AttendanceFileUnreadableError(
      'The file is not UTF-8 text. Export it again from the device.',
    );
  }
  if (decoded.includes('\u0000')) {
    throw new AttendanceFileUnreadableError('The file contains an unsupported NUL character.');
  }
  const withoutBom = decoded.startsWith('\uFEFF') ? decoded.slice(1) : decoded;
  const lines = withoutBom.split('\n').map((line, index) => ({
    lineNo: index + 1,
    text: line.endsWith('\r') ? line.slice(0, -1) : line,
  }));
  const kept = lines.filter((line) => line.text.trim() !== '');
  if (kept.length === 0) throw new AttendanceFileUnreadableError('The file is empty.');
  if (kept.length > ATTENDANCE_IMPORT_MAX_LINES)
    throw new AttendanceFileUnreadableError(
      'The file has more than 20000 lines. Split it and upload the parts one by one.',
    );
  return kept;
}

export function parseWallOrIso(value: string): Date | null {
  const match = WALL_OR_ISO.exec(value);
  if (!match) return null;
  const date = match[1]!;
  const time = match[2]!;
  const seconds = match[3] ?? '00';
  const offset = match[4] ?? '+05:45';
  const parsed = new Date(`${date}T${time}:${seconds}${offset}`);
  if (Number.isNaN(parsed.getTime())) return null;
  const back = new Date(parsed.getTime() + offsetMinutes(offset) * 60_000)
    .toISOString()
    .slice(0, 19);
  return back === `${date}T${time}:${seconds}` ? parsed : null;
}

/** The offset of a matched zone as minutes east of UTC: 'Z' 0, '+05:45' 345, '-03:00' -180. */
function offsetMinutes(offset: string): number {
  if (offset === 'Z') return 0;
  const sign = offset.startsWith('-') ? -1 : 1;
  const [hours = '0', minutes = '0'] = offset.slice(1).split(':');
  return sign * (Number(hours) * 60 + Number(minutes));
}
