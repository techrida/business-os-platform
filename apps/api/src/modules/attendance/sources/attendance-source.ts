// One source of attendance punches: a device export file today, a push receiver in H28 (plan names/people/api.md
// section 11d). Pure: no database and no clock of its own, the caller passes `now`.

export interface ParsedPunch {
  lineNo: number;
  deviceUserId: string;
  punchedAt: Date;
  punchType: string | null;
  verifyMode: string | null;
}
export interface ParsedFile {
  punches: ParsedPunch[];
  errors: {
    lineNo: number;
    rawLine: string;
    errorCode: 'bad_timestamp' | 'future_time' | 'unknown_device' | 'bad_format';
  }[];
}
export interface AttendanceSource {
  format: string;
  parse(bytes: Buffer, device: { serialNo: string }, now: Date): ParsedFile;
}
/** The whole file cannot be read: answered 422 import_file_unreadable with this message. */
export class AttendanceFileUnreadableError extends Error {}
