// Number patterns shared by the API (NumberingService, EmployeesService) and the workspace settings preview.
// One pattern is static text plus one `{SEQ:N}` token (N = 1..8) and optionally one `{FY}` token for the Nepali
// fiscal year, for example `E-{SEQ:4}` -> E-0001 or `E-{FY}-{SEQ:4}` -> E-2082/83-0001. Static text is limited
// to safe characters so a pattern can never inject SQL, HTML or a path separator beyond the FY slash.

export type NumberPatternPart =
  { kind: 'text'; text: string } | { kind: 'fy' } | { kind: 'seq'; pad: number };

export interface ParsedNumberPattern {
  pattern: string;
  parts: readonly NumberPatternPart[];
  seqPad: number;
  usesFiscalYear: boolean;
}

const STATIC_TEXT = /^[A-Za-z0-9._/-]*$/;
const TOKEN = /\{[^}]*\}/g;
const MAX_OUTPUT = 40;
/** Length of a Nepali fiscal-year label such as `2082/83`. */
const FY_LENGTH = 7;

/**
 * Parses and validates a number pattern. Returns null when the pattern is not safe or does not have exactly one
 * `{SEQ:N}` with N in 1..8, at most one `{FY}`, and static characters only. The formatted shortest output must fit
 * the employee number limit (40 characters).
 */
export function parseNumberPattern(pattern: string): ParsedNumberPattern | null {
  if (pattern.length === 0 || pattern.length > MAX_OUTPUT) return null;
  const parts: NumberPatternPart[] = [];
  let last = 0;
  let seqPad: number | null = null;
  let usesFiscalYear = false;
  let staticLength = 0;
  TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN.exec(pattern)) !== null) {
    const text = pattern.slice(last, match.index);
    if (!STATIC_TEXT.test(text)) return null;
    if (text !== '') {
      parts.push({ kind: 'text', text });
      staticLength += text.length;
    }
    const token = match[0];
    const seq = /^\{SEQ:([1-8])\}$/.exec(token);
    if (seq !== null) {
      if (seqPad !== null) return null;
      seqPad = Number(seq[1]);
      parts.push({ kind: 'seq', pad: seqPad });
    } else if (token === '{FY}') {
      if (usesFiscalYear) return null;
      usesFiscalYear = true;
      parts.push({ kind: 'fy' });
    } else {
      return null;
    }
    last = match.index + token.length;
  }
  const tail = pattern.slice(last);
  if (!STATIC_TEXT.test(tail)) return null;
  if (tail !== '') {
    parts.push({ kind: 'text', text: tail });
    staticLength += tail.length;
  }
  if (seqPad === null) return null;
  const shortest = staticLength + seqPad + (usesFiscalYear ? FY_LENGTH : 0);
  if (shortest > MAX_OUTPUT) return null;
  return { pattern, parts, seqPad, usesFiscalYear };
}

export function numberPatternUsesFiscalYear(pattern: string): boolean {
  return parseNumberPattern(pattern)?.usesFiscalYear ?? false;
}

export function numberPatternSeqPad(pattern: string): number | null {
  return parseNumberPattern(pattern)?.seqPad ?? null;
}

/**
 * Formats `seq` with the pattern. `fiscalYear` is required when the pattern has `{FY}`. Returns null for a bad
 * pattern, a non-positive sequence or an output longer than an employee number.
 */
export function formatNumberPattern(
  pattern: string,
  seq: number,
  fiscalYear?: string,
): string | null {
  const parsed = parseNumberPattern(pattern);
  if (parsed === null || !Number.isSafeInteger(seq) || seq < 1) return null;
  if (parsed.usesFiscalYear && (fiscalYear === undefined || fiscalYear === '')) return null;
  const out = parsed.parts
    .map((part) =>
      part.kind === 'text'
        ? part.text
        : part.kind === 'fy'
          ? (fiscalYear ?? '')
          : String(seq).padStart(part.pad, '0'),
    )
    .join('');
  return out.length <= MAX_OUTPUT ? out : null;
}

/**
 * The literal prefix before `{SEQ}` with `{FY}` filled in, for the `number_series.prefix` column the counters
 * screen shows. `E-{SEQ:4}` -> `E-`; `E-{FY}-{SEQ:4}` at 2082/83 -> `E-2082/83-`.
 */
export function numberPatternPrefix(pattern: string, fiscalYear = ''): string | null {
  const parsed = parseNumberPattern(pattern);
  if (parsed === null) return null;
  if (parsed.usesFiscalYear && fiscalYear === '') return null;
  const out: string[] = [];
  for (const part of parsed.parts) {
    if (part.kind === 'seq') break;
    out.push(part.kind === 'text' ? part.text : fiscalYear);
  }
  return out.join('');
}

/** The sequence number of `value` when it is exactly what the pattern forms for that sequence; else null. */
export function matchNumberPattern(
  pattern: string,
  value: string,
  fiscalYear?: string,
): number | null {
  const parsed = parseNumberPattern(pattern);
  if (parsed === null) return null;
  if (parsed.usesFiscalYear && (fiscalYear === undefined || fiscalYear === '')) return null;
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let source = '^';
  for (const part of parsed.parts) {
    if (part.kind === 'text') source += escape(part.text);
    else if (part.kind === 'fy') source += escape(fiscalYear ?? '');
    else source += `(\\d{${part.pad},})`;
  }
  source += '$';
  const match = new RegExp(source).exec(value);
  if (match === null) return null;
  const seq = Number(match[1]);
  if (!Number.isSafeInteger(seq) || seq < 1) return null;
  return formatNumberPattern(pattern, seq, fiscalYear) === value ? seq : null;
}

/** The live example the settings screen shows: `E-{SEQ:4}` -> `E-0001`. */
export function previewNumberPattern(pattern: string, fiscalYear?: string): string | null {
  return formatNumberPattern(pattern, 1, fiscalYear);
}
