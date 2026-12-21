// Pure rules of the unified 19-column party spreadsheet import (v0.8.0): the CSV reader, the per-line checks and the
// in-file organisation/contact marking. One master schema (columns A:S) serves every row; party_type picks customer,
// vendor or partner (blank defaults to customer). No database and no Nest, so a test can pin each rule. What the
// existing records hold is the service's business (party-imports.service.ts).
import {
  checkPartyImportPlace,
  parseEmailsCell,
  parsePhonesCell,
  PARTY_IMPORT_COLUMN_ALIASES,
  PARTY_IMPORT_COLUMNS,
  PARTY_IMPORT_MAX_ROWS,
  PARTY_IMPORT_REQUIRED,
  PARTY_TYPES,
  type PartyImportIssue,
  type PartyImportRow,
  type PartyType,
} from '@bos/contracts';

import { normalizePartyName, panMatchKey } from '../parties/parties.normalize';

/** A file-level refusal: the whole upload is unusable (400), not one line. */
export class PartyImportFileError extends Error {}

/**
 * Splits CSV text into records (RFC 4180): comma separated, `"` quotes a field, `""` is a quote inside one, a quoted
 * field may hold line breaks, rows end at CRLF, LF or CR. A leading byte-order mark is dropped, and a line with no
 * content at all is skipped. An unterminated quote and a stray quote inside an unquoted field are refused.
 */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  let i = 0;
  const endField = () => {
    record.push(field);
    field = '';
    wasQuoted = false;
  };
  const endRecord = () => {
    endField();
    if (!(record.length === 1 && record[0] === '')) records.push(record);
    record = [];
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        const next = text[i];
        if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r')
          throw new PartyImportFileError(
            'A quoted field is followed by text before the next comma',
          );
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      if (field !== '' || wasQuoted)
        throw new PartyImportFileError('A quote appears in the middle of an unquoted field');
      quoted = true;
      wasQuoted = true;
      i += 1;
    } else if (ch === ',') {
      endField();
      i += 1;
    } else if (ch === '\r' || ch === '\n') {
      endRecord();
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      field += ch;
      i += 1;
    }
  }
  if (quoted) throw new PartyImportFileError('A quoted field is never closed');
  if (field !== '' || record.length > 0 || wasQuoted) endRecord();
  return records;
}

/** A cell a spreadsheet would run as a formula when the value is opened: it starts with = + - @, a tab or a CR. */
export const startsLikeFormula = (value: string): boolean => /^[=+\-@\t\r]/.test(value);

/** Columns with their own structured parser or fixed vocabulary, so the generic text formula guard is skipped. */
const FORMULA_EXEMPT = new Set([
  'party_type',
  'website',
  'pan_vat_no',
  'kind',
  'vat_registered',
  'country',
  'default_currency',
  'contact_emails',
  'contact_phones',
  'contact_phone_labels',
  'contact_country',
  'contact_is_primary',
  'contact_email_labels',
]);

export interface ReadCsv {
  /** Data lines in order, with their 1-based line number (the header is line 1). */
  records: { line: number; cells: Record<string, string> }[];
}

/** Header names in lower-case with accepted legacy aliases mapped onto the master column names. */
function canonicalHeader(header: string[]): string[] {
  const raw = header.map((h) => h.trim().toLowerCase());
  const names = raw.map((name) => {
    const alias = (PARTY_IMPORT_COLUMN_ALIASES as Record<string, string>)[name];
    return alias ?? name;
  });
  const unknown = names.filter((n) => !(PARTY_IMPORT_COLUMNS as readonly string[]).includes(n));
  if (unknown.length > 0)
    throw new PartyImportFileError(
      `Unknown column ${unknown.map((n) => `"${n.slice(0, 40)}"`).join(', ')}. Use the master template's columns.`,
    );
  const repeated = names.filter((n, i) => names.indexOf(n) !== i);
  if (repeated.length > 0)
    throw new PartyImportFileError(`The column "${repeated[0]}" appears twice`);
  const missing = PARTY_IMPORT_REQUIRED.filter((c) => !names.includes(c));
  if (missing.length > 0)
    throw new PartyImportFileError(
      `The column ${missing.map((c) => `"${c}"`).join(', ')} is missing`,
    );
  return names;
}

/**
 * Reads a parsed table (the first row is the header) as the master template: the header names columns from the
 * 19-column schema in any order, with `pan`, `address_country`, `contact_email` and `contact_phone` accepted as
 * legacy aliases. Completely empty rows are skipped; the line number is the 1-based row in the table.
 */
export function readPartyTable(table: readonly (readonly string[])[]): ReadCsv {
  // A control character (NUL above all) cannot be stored and is never part of a name: refuse the file, not one cell.
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  const forbidden = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
  for (const row of table) {
    for (const cell of row) {
      if (forbidden.test(cell))
        throw new PartyImportFileError(
          'The file contains control characters. Re-save it as plain CSV UTF-8.',
        );
    }
  }
  const header = table[0];
  if (header === undefined) throw new PartyImportFileError('The file is empty');
  const names = canonicalHeader([...header]);
  const dataRows = table
    .slice(1)
    .map((row, index) => ({ row, line: index + 2 }))
    .filter(({ row }) => row.some((cell) => (cell ?? '').trim() !== ''));
  if (dataRows.length === 0) throw new PartyImportFileError('The file has a header but no rows');
  if (dataRows.length > PARTY_IMPORT_MAX_ROWS)
    throw new PartyImportFileError(`The file has more than ${PARTY_IMPORT_MAX_ROWS} rows`);
  const records = dataRows.map(({ row, line }) => {
    if (row.length > names.length)
      throw new PartyImportFileError(`Line ${line} has more fields than the header`);
    const cells: Record<string, string> = {};
    names.forEach((name, column) => {
      cells[name] = (row[column] ?? '').normalize('NFC').trim();
    });
    return { line, cells };
  });
  return { records };
}

/** Reads the CSV upload as the master template. */
export function readPartyCsv(input: string): ReadCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  return readPartyTable(parseCsv(text));
}

/** At most `max` UTF-16 units without splitting a character, so a cut never leaves half of a surrogate pair. */
export function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

const issue = (column: string | null, message: string): PartyImportIssue => ({ column, message });
const formulaIssue = (column: string): PartyImportIssue =>
  issue(
    column,
    `${column.replaceAll('_', ' ')} starts with =, +, - or @, which a spreadsheet would run as a formula`,
  );

/** The names a person sees for a column in a message. */
const label = (column: string) => column.replaceAll('_', ' ');

export interface CheckedLine {
  name: string;
  pan: string | null;
  issues: PartyImportIssue[];
  /** The columns as they will be created. Present when there is no issue. */
  values?: Record<string, string>;
}

/**
 * Checks one master-schema line. Every problem of the line is listed, not only the first. `legal_name` and
 * `contact_name` are required (Q-1 strict); `party_type` defaults to customer; industry/kind/vat_registered apply to
 * every party type. Shared place/PAN/kind/currency/email/phone/label rules are `checkPartyImportPlace`'s (contracts).
 */
export function checkLine(cells: Record<string, string>): CheckedLine {
  const issues: PartyImportIssue[] = [];
  const get = (column: string): string => cells[column] ?? '';
  const out: Record<string, string> = {};
  const text = (column: string, max: number, required: boolean): string => {
    const value = get(column);
    if (value === '') {
      if (required) issues.push(issue(column, `${label(column)} is required`));
      return '';
    }
    if (value.length > max)
      issues.push(issue(column, `${label(column)} is longer than ${max} characters`));
    else if (!FORMULA_EXEMPT.has(column) && startsLikeFormula(value))
      issues.push(formulaIssue(column));
    return value;
  };
  const guardFormula = (column: string): void => {
    if (!FORMULA_EXEMPT.has(column) && startsLikeFormula(get(column)))
      issues.push(formulaIssue(column));
  };

  const rawType = get('party_type').trim().toLowerCase();
  let partyType: PartyType | undefined;
  if (rawType === '') partyType = 'customer';
  else if ((PARTY_TYPES as readonly string[]).includes(rawType)) partyType = rawType as PartyType;
  else issues.push(issue('party_type', `party type must be one of ${PARTY_TYPES.join(', ')}`));
  out.party_type = partyType ?? rawType;

  const legalName = text('legal_name', 200, true);
  if (legalName !== '' && normalizePartyName(legalName) === '')
    issues.push(issue('legal_name', 'legal name needs letters or digits'));
  out.legal_name = legalName;

  out.industry = text('industry', 100, false);
  out.contact_name = text('contact_name', 200, true);
  out.contact_title = text('contact_title', 100, false);

  guardFormula('address_line');
  guardFormula('address_city');
  const place = checkPartyImportPlace(cells);
  issues.push(...place.issues);
  Object.assign(out, place.values);

  const rawPan = get('pan_vat_no') || get('pan');
  return issues.length === 0
    ? {
        name: legalName,
        pan: rawPan === '' ? null : rawPan,
        issues,
        values: out,
      }
    : { name: legalName, pan: rawPan === '' ? null : rawPan, issues };
}

/**
 * What identifies a line against existing records and other lines: the PAN when it has one, otherwise the normalised
 * legal name. Organisation identity is shared across party types (I-2: another party_type adds a role). Null without
 * a valid name or PAN.
 */
export function identityKey(values: Record<string, string>): string | null {
  const pan = values.pan_vat_no ?? '';
  if (pan !== '') {
    const key = panMatchKey(pan);
    if (key !== null) return `pan:${key}`;
  }
  const name = normalizePartyName(values.legal_name ?? '');
  return name === '' ? null : `name:${name}`;
}

/** A row's contact identity: its emails when it has any, else its phones, else its normalised contact name. */
function contactKeys(values: Record<string, string>): {
  keys: string[];
  kind: 'email' | 'phone' | 'name';
} | null {
  const emails = parseEmailsCell(values.contact_emails ?? '');
  if (emails.ok && emails.emails.length > 0) {
    return { keys: emails.emails.map((email) => `email:${email.email}`), kind: 'email' };
  }
  const phones = parsePhonesCell(values.contact_phones ?? '');
  if (phones.ok && phones.phones.length > 0) {
    return { keys: phones.phones.map((phone) => `phone:${phone.e164}`), kind: 'phone' };
  }
  const name = normalizePartyName(values.contact_name ?? '');
  return name === '' ? null : { keys: [`name:${name}`], kind: 'name' };
}

interface FileGroup {
  nameKey: string;
  panKey: string | null;
  firstLine: number;
  contactLines: Map<string, number>;
  primaryLine: number | null;
  firstSeen: boolean;
}

/**
 * The checked lines of one file as the preview's rows. Rows for the same organisation (same normalised legal name, or
 * same PAN) across any party types become one organisation: another party_type adds a role (I-2) and repeated rows
 * add contacts. A line is a duplicate only when it repeats a contact already seen on that organisation in this file
 * (same email, else phone, else name), or adds no contact to an organisation an earlier line already created. A second
 * contact_is_primary=yes for the same organisation in one file is a row error (Q-1).
 */
export function buildRows(
  records: readonly { line: number; cells: Record<string, string> }[],
): PartyImportRow[] {
  const groupsByName = new Map<string, FileGroup[]>();
  const groupsByPan = new Map<string, FileGroup>();
  return records.map(({ line, cells }): PartyImportRow => {
    const checked = checkLine(cells);
    const base = {
      line,
      name: clip(checked.name, 500),
      pan: checked.pan === null ? null : clip(checked.pan, 100),
    };
    if (checked.values === undefined) return { ...base, status: 'error', issues: checked.issues };
    const values = checked.values;
    const nameKey = normalizePartyName(values.legal_name ?? '');
    const identity = identityKey(values);
    const panKey = identity?.startsWith('pan:') === true ? identity : null;

    let group = panKey === null ? undefined : groupsByPan.get(panKey);
    if (group === undefined) {
      const candidates = groupsByName.get(nameKey) ?? [];
      group = candidates.find(
        (candidate) => panKey === null || candidate.panKey === null || candidate.panKey === panKey,
      );
    }
    if (group === undefined) {
      group = {
        nameKey,
        panKey,
        firstLine: line,
        contactLines: new Map(),
        primaryLine: null,
        firstSeen: false,
      };
      const list = groupsByName.get(nameKey) ?? [];
      list.push(group);
      groupsByName.set(nameKey, list);
    }
    if (panKey !== null) {
      if (group.panKey === null) group.panKey = panKey;
      if (group.panKey === panKey) groupsByPan.set(panKey, group);
    }

    const hasContact = (values.contact_name ?? '') !== '';
    if (!hasContact) {
      if (group.firstSeen) {
        return {
          ...base,
          status: 'duplicate',
          issues: [
            issue(
              null,
              `No new contact for this organization since line ${group.firstLine} of this file`,
            ),
          ],
        };
      }
      group.firstSeen = true;
      return { ...base, status: 'valid', issues: [], values };
    }

    const contact = contactKeys(values);
    if (contact !== null) {
      const earlier = contact.keys
        .map((key) => group.contactLines.get(key))
        .filter((value): value is number => value !== undefined)
        .sort((a, b) => a - b)[0];
      if (earlier !== undefined) {
        return {
          ...base,
          status: 'duplicate',
          issues: [
            issue(
              null,
              `Same ${contact.kind} as line ${earlier} of this file on this organization`,
            ),
          ],
        };
      }
    }

    const requested = values.contact_is_primary ?? '';
    if (requested === 'yes' && group.primaryLine !== null) {
      return {
        ...base,
        status: 'error',
        issues: [
          issue(
            'contact_is_primary',
            `Only one contact per organization can be primary (line ${group.primaryLine} already is)`,
          ),
        ],
      };
    }

    if (contact !== null) {
      for (const key of contact.keys)
        if (!group.contactLines.has(key)) group.contactLines.set(key, line);
    }
    if (requested !== 'no' && group.primaryLine === null) group.primaryLine = line;
    group.firstSeen = true;
    return { ...base, status: 'valid', issues: [], values };
  });
}

export const countStatuses = (rows: readonly PartyImportRow[]) => ({
  rowCount: rows.length,
  validCount: rows.filter((r) => r.status === 'valid').length,
  createdCount: rows.filter((r) => r.status === 'created').length,
  duplicateCount: rows.filter((r) => r.status === 'duplicate').length,
  errorCount: rows.filter((r) => r.status === 'error').length,
});
