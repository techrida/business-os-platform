// Contracts of the unified party spreadsheet import (v0.8.0): one 19-column master schema (A:S) serves .csv/.xlsx/.ods
// for customers, vendors, partners and mixed rows. Every row names party_type; gaps block actions, not entry (only
// legal_name and contact_name are required). The upload is parsed and checked into a stored preview (one row per
// line, with its errors, near-match warnings and the user's merge/attach choice); only the valid rows of that preview
// are committed, in one transaction. The file itself is never stored.
import { z } from 'zod';

import { AddressLinesSchema } from './addresses.js';
import { isCountryCode } from './countries.js';
import { PanVatNoSchema, nepalPanProblem } from './crm.js';
import { EMAIL_LABELS, formatEmailsCell, parseEmailsCell, type EmailLabel } from './emails.js';
import { CurrencySchema } from './money.js';
import {
  PartyImportResolutionSchema,
  PartyNearMatchSchema,
  type PartyImportResolution,
} from './parties.js';
import {
  MAX_PARTY_PHONES,
  PHONE_LABELS,
  type PartyPhoneInput,
  PartyPhonesSchema,
  phoneCountryFromE164,
  phoneProblem,
} from './phones.js';
import { normalizeWebsite } from './website.js';

import { PARTY_KINDS } from './constants/parties.js';

/** The batch kinds a stored import may carry (the master import and partner batches included). */
export const PARTY_IMPORT_BATCH_KINDS = ['customer', 'vendor', 'partner', 'party'] as const;
export const PartyImportBatchKindSchema = z.enum(PARTY_IMPORT_BATCH_KINDS);
export type PartyImportBatchKind = z.infer<typeof PartyImportBatchKindSchema>;

/** Kept as the batch-kind alias for existing callers; the unified import no longer has per-kind templates. */
export const PARTY_IMPORT_KINDS = PARTY_IMPORT_BATCH_KINDS;
export const PartyImportKindSchema = PartyImportBatchKindSchema;
export type PartyImportKind = PartyImportBatchKind;

/** The party type of one master-schema row. */
export const PARTY_TYPES = ['customer', 'vendor', 'partner'] as const;
export const PartyTypeSchema = z.enum(PARTY_TYPES);
export type PartyType = z.infer<typeof PartyTypeSchema>;

/** The largest upload (2 MiB) and the most data rows (header excluded) one file may hold. */
export const PARTY_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const PARTY_IMPORT_MAX_ROWS = 2000;

/** The single master header, in order: columns A through S. Every upload uses these 19 columns. */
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
  'contact_email_labels',
] as const;
export type PartyImportColumn = (typeof PARTY_IMPORT_COLUMNS)[number];

/** Safe preview projection of normalised master-schema columns (never includes internal `__*` keys). */
export const PartyImportRowFieldsSchema = z.strictObject({
  party_type: z.string().optional(),
  legal_name: z.string().optional(),
  website: z.string().optional(),
  pan_vat_no: z.string().optional(),
  industry: z.string().optional(),
  kind: z.string().optional(),
  vat_registered: z.string().optional(),
  address_line: z.string().optional(),
  address_city: z.string().optional(),
  country: z.string().optional(),
  default_currency: z.string().optional(),
  contact_name: z.string().optional(),
  contact_title: z.string().optional(),
  contact_emails: z.string().optional(),
  contact_phones: z.string().optional(),
  contact_phone_labels: z.string().optional(),
  contact_country: z.string().optional(),
  contact_is_primary: z.string().optional(),
  contact_email_labels: z.string().optional(),
});
export type PartyImportRowFields = z.infer<typeof PartyImportRowFieldsSchema>;

/** Header aliases accepted in place of master column names (older sheets/templates). */
export const PARTY_IMPORT_COLUMN_ALIASES = {
  pan: 'pan_vat_no',
  address_country: 'country',
  contact_email: 'contact_emails',
  contact_phone: 'contact_phones',
} as const;

/** Columns a row must fill. Everything else is optional, derived (Q-3) or defaults. */
export const PARTY_IMPORT_REQUIRED = ['legal_name', 'contact_name'] as const;

/** The example row of the master template (a customer row with every column filled). */
export const PARTY_IMPORT_EXAMPLE = [
  'customer',
  'Himalayan Traders Pvt. Ltd.',
  'https://example.com',
  '123456789',
  'Retail',
  'company',
  'no',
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
  'billing; work',
] as const satisfies readonly string[];

/** Shortens a cell for a message, so one long cell cannot push the message past its limit. */
const quoteCell = (value: string): string =>
  `"${value.length > 40 ? `${value.slice(0, 40)}…` : value}"`;

/**
 * Reads a phones cell (FX9): numbers separated by semicolons, each `+<code> <number>` or plain E.164
 * (`+1 4155552671; +977 9812345678`). Spaces, hyphens and brackets inside a number are dropped; anything else is
 * refused rather than guessed. The country of each number comes from its calling code, and the first number is the
 * primary one. An empty cell is no numbers. One leading apostrophe is dropped: the downloaded template writes
 * `'+977 …` so a spreadsheet does not run the `+` as a formula.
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

/**
 * Reads a `contact_email_labels` cell (I-1): labels separated by semicolons, one per email address, each one of
 * `work`, `personal`, `billing`, `other`. One leading apostrophe is dropped (spreadsheet formula guard). An empty
 * cell is no labels.
 */
export function parseEmailLabelsCell(
  cell: string,
): { ok: true; labels: EmailLabel[] } | { ok: false; message: string } {
  const text = cell.trim().replace(/^'/, '');
  if (text === '') return { ok: true, labels: [] };
  const items = text.split(';').map((item) => item.trim().toLowerCase());
  if (items.some((item) => item === ''))
    return { ok: false, message: 'separate email labels with one semicolon, with no empty item' };
  const invalid = items.find((item) => !(EMAIL_LABELS as readonly string[]).includes(item));
  if (invalid !== undefined)
    return { ok: false, message: `email labels must be one of ${EMAIL_LABELS.join(', ')}` };
  return { ok: true, labels: items as EmailLabel[] };
}

/** The canonical text of an email-labels cell: the labels in order, joined by `;`. */
export const formatEmailLabelsCell = (labels: readonly EmailLabel[]): string => labels.join(';');

/** What `checkPartyImportPlace` found: every problem, and the checked columns as they will be created. */
export interface PartyImportPlaceCheck {
  issues: PartyImportIssue[];
  values: Record<string, string>;
}

const columnLabel = (column: string) => column.replaceAll('_', ' ');

const YES = new Set(['yes', 'y', 'true', '1']);
const NO = new Set(['no', 'n', 'false', '0']);

/** Reads a yes/no cell; an empty cell is `fallback`. */
function readYesNo(raw: string, fallback: boolean): { ok: true; value: boolean } | { ok: false } {
  const value = raw.trim().toLowerCase();
  if (value === '') return { ok: true, value: fallback };
  if (YES.has(value)) return { ok: true, value: true };
  if (NO.has(value)) return { ok: true, value: false };
  return { ok: false };
}

/** Currency derived from the country when `default_currency` is blank (Q-3). */
export function defaultCurrencyForCountry(country: string): 'NPR' | 'INR' | 'USD' {
  if (country === 'NP') return 'NPR';
  if (country === 'IN') return 'INR';
  return 'USD';
}

/**
 * The shared checks of one master-schema row: optional address (line and city together), `country` defaulting NP
 * and `kind`/`vat_registered`/`default_currency` defaulted from it (Q-3/Q-4), website, PAN/VAT shape and Nepal rule,
 * emails, phones, phone and email labels, and contact flags. `party_type`, `legal_name`, `contact_name` and the text
 * lengths stay with the row checker. Cells are expected trimmed.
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

  const rawWebsite = get('website');
  if (rawWebsite === '') values.website = '';
  else {
    const normalized = normalizeWebsite(rawWebsite);
    if (normalized === null)
      issues.push({
        column: 'website',
        message: 'website must be an http(s) address such as example.com',
      });
    else values.website = normalized;
  }

  const rawKind = get('kind').toLowerCase();
  if (rawKind === '') {
    values.kind = country === '' ? '' : country === 'NP' ? 'company' : 'foreign';
  } else if (!(PARTY_KINDS as readonly string[]).includes(rawKind)) {
    issues.push({
      column: 'kind',
      message: `kind must be one of ${PARTY_KINDS.join(', ')}`,
    });
    values.kind = '';
  } else if (country !== '' && (rawKind === 'foreign') !== (country !== 'NP')) {
    issues.push({
      column: 'kind',
      message:
        country === 'NP'
          ? 'a Nepal party cannot be foreign; use company or proprietor'
          : 'a party outside Nepal must be foreign',
    });
    values.kind = '';
  } else values.kind = rawKind;

  const rawVat = get('vat_registered');
  const vat = readYesNo(rawVat, false);
  if (!vat.ok) {
    issues.push({ column: 'vat_registered', message: 'vat registered must be yes or no' });
    values.vat_registered = '';
  } else values.vat_registered = vat.value ? 'yes' : 'no';

  const rawCurrency = get('default_currency').toUpperCase();
  if (rawCurrency === '') {
    values.default_currency = country === '' ? '' : defaultCurrencyForCountry(country);
  } else if (!CurrencySchema.safeParse(rawCurrency).success) {
    issues.push({
      column: 'default_currency',
      message: 'default currency must be one of NPR, INR, USD',
    });
    values.default_currency = '';
  } else values.default_currency = rawCurrency;

  const rawPan = get('pan_vat_no', 'pan').toUpperCase();
  if (rawPan === '') values.pan_vat_no = '';
  else {
    const pan = PanVatNoSchema.safeParse(rawPan);
    if (!pan.success)
      issues.push({
        column: 'pan_vat_no',
        message: 'pan vat no must be 5 to 20 letters, digits or hyphens',
      });
    else if (country !== '' && nepalPanProblem(country, pan.data) !== null)
      issues.push({
        column: 'pan_vat_no',
        message: 'a PAN or VAT number for a party in Nepal must be exactly 9 digits',
      });
    else values.pan_vat_no = pan.data.toUpperCase();
  }

  const emails = parseEmailsCell(get('contact_emails', 'contact_email'));
  if (emails.ok) values.contact_emails = formatEmailsCell(emails.emails);
  else issues.push({ column: 'contact_emails', message: `contact emails: ${emails.message}` });

  const rawEmailLabels = get('contact_email_labels');
  const emailLabels = parseEmailLabelsCell(rawEmailLabels);
  if (!emailLabels.ok) {
    issues.push({ column: 'contact_email_labels', message: emailLabels.message });
  } else if (emailLabels.labels.length === 0) {
    values.contact_email_labels = '';
  } else if (!emails.ok) {
    // The emails issue is already listed; the labels cannot be aligned without them.
    values.contact_email_labels = '';
  } else if (emails.emails.length === 0) {
    issues.push({
      column: 'contact_email_labels',
      message: 'contact email labels need at least one email address',
    });
  } else if (emailLabels.labels.length !== emails.emails.length) {
    issues.push({
      column: 'contact_email_labels',
      message: `provide one label for each email address (${emails.emails.length})`,
    });
  } else values.contact_email_labels = formatEmailLabelsCell(emailLabels.labels);

  const phones = parsePhonesCell(get('contact_phones', 'contact_phone'));
  if (phones.ok) values.contact_phones = formatPhonesCell(phones.phones);
  else issues.push({ column: 'contact_phones', message: `contact phones: ${phones.message}` });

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

  const rawPrimary = get('contact_is_primary');
  const primary = readYesNo(rawPrimary, false);
  if (!primary.ok) {
    issues.push({ column: 'contact_is_primary', message: 'contact is primary must be yes or no' });
    values.contact_is_primary = '';
  } else values.contact_is_primary = rawPrimary === '' ? '' : primary.value ? 'yes' : 'no';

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
  /** Safe normalised CSV columns returned to the review screen (internal `__*` keys stripped). */
  fields: PartyImportRowFieldsSchema.optional(),
  /** First valid line sharing the same organisation group (used to keep one near-match choice per org). */
  groupLine: z.number().int().min(2).optional(),
  /** The party the line created or attached to. */
  recordId: z.guid().optional(),
  /** Existing parties that may be the same organization (Q-7): same PAN, same email domain or a similar name. */
  nearMatches: z.array(PartyNearMatchSchema).optional(),
  /** The user's choice for a near match: create a new party, or attach this row to `targetPartyId` (Q-7). */
  resolution: PartyImportResolutionSchema.optional(),
  targetPartyId: z.guid().optional(),
});
export type PartyImportRow = z.infer<typeof PartyImportRowSchema>;

/** `POST /v1/imports/:id/resolution`: persist the user's merge/attach or new choice for one preview row (Q-7). */
export const ResolvePartyImportRowBodySchema = z
  .strictObject({
    line: z.number().int().min(2),
    resolution: PartyImportResolutionSchema,
    targetPartyId: z.guid().optional(),
  })
  .superRefine((body, ctx) => {
    if (body.resolution === 'attach' && body.targetPartyId === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['targetPartyId'],
        message: 'choose the existing party to attach to',
      });
    }
  });
export type ResolvePartyImportRowBody = z.infer<typeof ResolvePartyImportRowBodySchema>;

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

export type PartyImportEmailLabel = EmailLabel;
export type PartyImportRowResolution = PartyImportResolution;
