// CSV of an audit export. No before/after/meta column: the export carries who, when, what and which record only.
// csvCell is the workspace rule (apps/workspace/src/lib/csv.ts:8-13): a value a spreadsheet would run as a formula
// gets a leading apostrophe.
import type { AuditEventDto } from '@bos/contracts';

/** Rows read per search call while exporting (the most audit.search_events returns). */
export const AUDIT_EXPORT_PAGE = 500;
/** Search calls one export may make before it stops and reports truncated (200,000 matching rows). */
export const AUDIT_EXPORT_MAX_PAGES = 400;
export const AUDIT_CSV_HEADER = [
  'id',
  'occurred_at',
  'actor_kind',
  'actor_id',
  'actor_name',
  'action',
  'entity_type',
  'entity_id',
  'ip',
  'correlation_id',
] as const;

export function csvCell(_value: string | null | undefined): string {
  throw new Error('not implemented');
}

/** The byte-order mark, the header row and CRLF: the first chunk of every export. */
export function auditCsvStart(): string {
  throw new Error('not implemented');
}

/** One event as one CSV line ending in CRLF, columns in AUDIT_CSV_HEADER order. */
export function auditCsvLine(_e: AuditEventDto): string {
  throw new Error('not implemented');
}
