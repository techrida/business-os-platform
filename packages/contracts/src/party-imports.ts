// Contracts of the unified customer/vendor spreadsheet import (round 5 K1, Kuu K-M3; master-schema correction
// 2026-12-16). One master 18-column schema serves .csv/.xlsx/.ods: every row names party_type (customer | vendor),
// customer-only and vendor-only fields are refused when filled on the wrong type, and the upload is parsed and
// checked into a stored preview (one row per line, with its errors). Only the valid rows of that preview are
// committed, in one transaction. The file itself is never stored.
import { z } from 'zod';

import { AddressLinesSchema } from './addresses.js';
import { isCountryCode } from './countries.js';
import { nepalPanProblem } from './crm.js';
import { formatEmailsCell, parseEmailsCell, type PartyEmailInput } from './emails.js';
import {
  MAX_PARTY_PHONES,
  PHONE_LABELS,
  type PartyPhoneInput,
  PartyPhonesSchema,
  phoneCountryFromE164,
  phoneProblem,
} from './phones.js';

export const PARTY_IMPORT_KINDS = ['customer', 'vendor', 'party'] as const;
export const PartyImportKindSchema = z.enum(PARTY_IMPORT_KINDS);
export type PartyImportKind = z.infer<typeof PartyImportKindSchema>;

/** The party type of one master-schema row. */
export const PARTY_TYPES = ['customer', 'vendor'] as const;
export const PartyTypeSchema = z.enum(PARTY_TYPES);
export type PartyType = z.infer<typeof PartyTypeSchema>;

/** The largest upload (2 MiB) and the most data rows (header excluded) one file may hold. */
export const PARTY_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const PARTY_IMPORT_MAX_ROWS = 2000;

/** The single master header, in order. Every upload uses these 18 columns. */
export const PARTY_IMPORT_COLUMNS = [
  'party_type',
  'legal_name',
  'website',
  'pan_vat_no',
  'industry',
  'kind',
  'vat_registered',
  'address_line',
  'address_city',
  'country',
  'default_currency',
  'contact_name',
  'contact_title',
  'contact_emails',
  'contact_phones',
  'contact_phone_labels',
  'contact_country',
  'contact_is_primary',
] as const;

/** Header aliases accepted in place of master column names (older sheets/templates). */
export const PARTY_IMPORT_COLUMN_ALIASES = {
  pan: 'pan_vat_no',
  address_country: 'country',
  contact_email: 'contact_emails',
  contact_phone: 'contact_phones',
} as const;

/** Header columns required. Only party_type and legal_name are required in every row. */
export const PARTY_IMPORT_REQUIRED = ['party_type', 'legal_name'] as const;

/** The example row of the master template (one customer row; type-specific vendor cells are blank). */
export const PARTY_IMPORT_EXAMPLE = [
  'customer',
  'Himalayan Traders Pvt. Ltd.',
  'https://example.com',
  '123456789',
  'Retail',
  '',
  '',
  'Thapathali Marg 12',
  'Kathmandu',
  'NP',
  'NPR',
  'Sita Sharma',
  'Accounts Manager',
  'accounts@example.com; sita@example.com',
  '+977 9812345678; +977 1-4123456',
  'mobile; landline',
  'NP',
  'yes',
] as const satisfies readonly string[];

/** Shortens a cell for a message, so one long cell cannot push the message past its limit. */
const quoteCell = (value: string): string =>
  `"${value.length > 40 ? `${value.slice(0, 40)}…` : value}"`;

/**
 * Reads a phones cell (FX9): numbers separated by semicolons, each `+<code> <number>` or plain E.164
 * (`+1 4155552671; +977 9812345678`). Spaces, hyphens and brackets inside a number are dropped; anything else is
 * refused rather than guessed. The country of each number comes from its calling code, and the first number is the
 * primary one. An empty cell is no numbers. One leading apostrophe is dropped: the downloaded template writes
 * `'+977 …` so a spreadsheet does not run the `+` as a formula (`csvCell` in the workspace).
 */
export function parsePhonesCell(
  cell: string,
): { ok: true; phones: PartyPhoneInput[] } | { ok: false; message: string } {
  const text = cell.trim().replace(/^'/, '');
  if (text.trim() === '') return { ok: true, phones: [] };
  const items = text.split(';').map((item) => item.trim());
  if (items.some((item) => item === ''))
    return { ok: false, message: 'separate phone numbers with one semicolon, with no empty item' };
  if (items.length > MAX_PARTY_PHONES)
    return { ok: false, message: `at most ${MAX_PARTY_PHONES} phone numbers` };
  const phones: PartyPhoneInput[] = [];
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    const e164 = item.replace(/[\s\-()]/g, '');
    if (!/^\+\d+$/.test(e164))
      return {
        ok: false,
        message: `${quoteCell(item)} must be + and the country code, then the number, such as +977 9812345678`,
      };
    const country = phoneCountryFromE164(e164);
    if (country === null)
      return { ok: false, message: `${quoteCell(item)} does not start with a known country code` };
    const problem = phoneProblem(country, e164);
    if (problem !== null) return { ok: false, message: `${quoteCell(item)}: ${problem}` };
    if (seen.has(e164)) return { ok: false, message: `${quoteCell(item)} is listed twice` };
    seen.add(e164);
    phones.push({ country, e164, isPrimary: index === 0 });
  }
  // The list rules (one primary, the cap, no repeats) are the form's; the checks above already meet them.
  const list = PartyPhonesSchema.safeParse(phones);
  if (!list.success)
    return { ok: false, message: list.error.issues[0]?.message ?? 'invalid phones' };
  return { ok: true, phones: list.data };
}

/** The canonical text of a phones cell: the E.164 numbers, primary first, joined by `;`. `parsePhonesCell` reads it. */
export const formatPhonesCell = (phones: readonly { e164: string }[]): string =>
  phones.map((phone) => phone.e164).join(';');

/** What `checkPartyImportPlace` found: every problem, and the checked columns as they will be created. */
export interface PartyImportPlaceCheck {
  issues: PartyImportIssue[];
  values: Record<string, string>;
}

const columnLabel = (column: string) => column.replaceAll('_', ' ');

/**
 * The shared checks of one master-schema row: optional address (line and city together), `country` defaulting NP,
 * `contact_country` defaulting the row country, emails, phones and phone labels. Seller profile columns (PAN,
 * kind/vat, industry, party_type) are the row checker's. Cells are expected trimmed.
 */
export function checkPartyImportPlace(
  cells: Readonly<Record<string, string>>,
): PartyImportPlaceCheck {
  const issues: PartyImportIssue[] = [];
  const values: Record<string, string> = {};
  const get = (column: string, alias?: string): string => {
    const value = (cells[column] ?? '').trim();
    if (value !== '' || alias === undefined) return value;
    return (cells[alias] ?? '').trim();
  };

  const line = get('address_line');
  const city = get('address_city');
  if (line !== '' || city !== '') {
    if (line === '')
      issues.push({
        column: 'address_line',
        message: 'address line is required when a city is given',
      });
    if (city === '')
      issues.push({
        column: 'address_city',
        message: 'address city is required when an address line is given',
      });
    if (line !== '' && city !== '') {
      const parsed = AddressLinesSchema.safeParse({ line, city });
      if (!parsed.success)
        for (const problem of parsed.error.issues)
          issues.push({
            column: `address_${String(problem.path[0])}`,
            message: `${columnLabel(`address_${String(problem.path[0])}`)} is too long`,
          });
    }
  }
  values.address_line = line;
  values.address_city = city;

  const rawCountry = get('country', 'address_country').toUpperCase();
  let country = 'NP';
  if (rawCountry !== '') {
    if (!isCountryCode(rawCountry)) {
      issues.push({
        column: 'country',
        message: 'country must be a 2-letter country code such as NP',
      });
      country = '';
    } else country = rawCountry;
  }
  values.country = country;

  const emails = parseEmailsCell(get('contact_emails', 'contact_email'));
  if (emails.ok) values.contact_emails = formatEmailsCell(emails.emails);
  else issues.push({ column: 'contact_emails', message: `contact emails: ${emails.message}` });

  const phones = parsePhonesCell(get('contact_phones', 'contact_phone'));
  if (phones.ok) values.contact_phones = formatPhonesCell(phones.phones);
  else
    issues.push({
      column: 'contact_phones',
      message: `contact phones: ${phones.message}`,
    });

  const rawLabels = get('contact_phone_labels');
  if (rawLabels === '' || !phones.ok) {
    values.contact_phone_labels = '';
  } else if (phones.phones.length === 0) {
    issues.push({
      column: 'contact_phone_labels',
      message: 'contact phone labels need at least one phone number',
    });
  } else {
    const labels = rawLabels.split(';').map((item) => item.trim().toLowerCase());
    if (labels.some((item) => item === ''))
      issues.push({
        column: 'contact_phone_labels',
        message: 'separate phone labels with one semicolon, with no empty item',
      });
    else if (labels.length !== phones.phones.length)
      issues.push({
        column: 'contact_phone_labels',
        message: `provide one label for each phone number (${phones.phones.length})`,
      });
    else if (labels.some((item) => !(PHONE_LABELS as readonly string[]).includes(item)))
      issues.push({
        column: 'contact_phone_labels',
        message: `phone labels must be one of ${PHONE_LABELS.join(', ')}`,
      });
    else values.contact_phone_labels = labels.join(';');
  }

  const rawContactCountry = get('contact_country').toUpperCase();
  if (rawContactCountry === '') {
    values.contact_country = country || 'NP';
  } else if (!isCountryCode(rawContactCountry)) {
    issues.push({
      column: 'contact_country',
      message: 'contact country must be a 2-letter country code such as NP',
    });
    values.contact_country = '';
  } else values.contact_country = rawContactCountry;

  return { issues, values };
}

/** The shared PAN/VAT rule for any party type: a Nepal row's number is 9 digits when present; foreign rows are loose. */
export function partyImportPanProblem(country: string, pan: string): string | null {
  return nepalPanProblem(country, pan);
}

export const PARTY_IMPORT_ROW_STATUSES = ['valid', 'duplicate', 'error', 'created'] as const;
export const PartyImportRowStatusSchema = z.enum(PARTY_IMPORT_ROW_STATUSES);
export type PartyImportRowStatus = z.infer<typeof PartyImportRowStatusSchema>;

export const PARTY_IMPORT_BATCH_STATUSES = ['previewed', 'committed', 'expired'] as const;
export const PartyImportBatchStatusSchema = z.enum(PARTY_IMPORT_BATCH_STATUSES);
export type PartyImportBatchStatus = z.infer<typeof PartyImportBatchStatusSchema>;

export const PartyImportIssueSchema = z.strictObject({
  /** The column the problem is in, or null for a problem of the whole line. */
  column: z.string().nullable(),
  message: z.string().min(1).max(300),
});
export type PartyImportIssue = z.infer<typeof PartyImportIssueSchema>;

/** One data line of the file, 1-based as a spreadsheet counts (the header is line 1, the first record line 2). */
export const PartyImportRowSchema = z.strictObject({
  line: z.number().int().min(2),
  /** The legal name as read, for the preview and the error report. */
  name: z.string().max(500),
  /** The PAN as read (trimmed), or null when the line had none. */
  pan: z.string().max(100).nullable(),
  status: PartyImportRowStatusSchema,
  issues: z.array(PartyImportIssueSchema),
  /** The columns as normalised for commit: present on a valid or created line, absent on a refused one. */
  values: z.record(z.string(), z.string()).optional(),
  /** The customer or vendor the line created. */
  recordId: z.guid().optional(),
});
export type PartyImportRow = z.infer<typeof PartyImportRowSchema>;

export const PartyImportBatchSchema = z.strictObject({
  id: z.guid(),
  kind: PartyImportKindSchema,
  status: PartyImportBatchStatusSchema,
  fileName: z.string(),
  rowCount: z.number().int().min(0),
  /** Lines that will be created when the batch is committed (0 after the commit). */
  validCount: z.number().int().min(0),
  createdCount: z.number().int().min(0),
  duplicateCount: z.number().int().min(0),
  errorCount: z.number().int().min(0),
  createdByUserId: z.guid(),
  createdAt: z.iso.datetime({ offset: true }),
  committedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type PartyImportBatch = z.infer<typeof PartyImportBatchSchema>;

export const PartyImportDetailSchema = PartyImportBatchSchema.extend({
  rows: z.array(PartyImportRowSchema),
});
export type PartyImportDetail = z.infer<typeof PartyImportDetailSchema>;

/** `POST /v1/imports?filename=` takes the file as raw bytes; this is its query. */
export const PreviewPartyImportQuerySchema = z.strictObject({
  filename: z
    .string()
    .trim()
    .min(1)
    .max(200)
    // eslint-disable-next-line no-control-regex -- refusing control characters is the point
    .refine((v) => !/[\u0000-\u001F\u007F]/.test(v), 'must not contain control characters')
    .default('import.csv'),
});

export const ListPartyImportsQuerySchema = z.strictObject({
  kind: PartyImportKindSchema.optional(),
});

export type PartyImportEmailInput = PartyEmailInput;
