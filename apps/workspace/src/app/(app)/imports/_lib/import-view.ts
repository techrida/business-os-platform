import {
  PARTY_IMPORT_COLUMNS,
  PARTY_IMPORT_EXAMPLE,
  PARTY_IMPORT_MAX_BYTES,
  PARTY_IMPORT_MAX_ROWS,
  PARTY_IMPORT_REQUIRED,
  type PartyImportDetail,
  type PartyImportKind,
  type PartyImportResolution,
  type PartyImportRow,
  type PartyImportRowStatus,
  type PartyKind,
  type PartyNearMatchReason,
  type PartyType,
  type Permission,
} from '@bos/contracts';
import writeXlsxFile from 'write-excel-file/node';

import { csvDocument } from '@/lib/csv';

/**
 * The one master party import screen: one 19-column schema (A:S) covers customers, vendors and partners in
 * .csv, .xlsx and .ods. Every row names `party_type` and fills `legal_name` + `contact_name`; a later row for the
 * same organization with another `party_type` adds that role (I-2), and near matches let the user choose between a
 * new organization and attaching to an existing one (Q-7).
 */
export const IMPORT_KINDS = {
  parties: {
    kind: 'party' as const,
    singular: 'party',
    plural: 'parties',
    title: 'Import parties from a spreadsheet',
    listHref: '/imports',
    help: 'One master schema for customers, vendors and partners: every row names party_type (customer, vendor or partner), and only legal_name and contact_name are required. Rows with the same legal_name add roles to the same organization instead of a second organization (another party_type adds its role), and repeated rows add contacts. A contact already on an organization is skipped, so uploading the same file twice creates nothing the second time. Near matches are shown as warnings so you can create a new organization or attach the row to an existing one.',
    format:
      'Formats: .csv (UTF-8), .xlsx or .ods (first sheet), all with the same 19 columns (A:S). party_type is customer, vendor or partner (blank defaults to customer). kind is company, proprietor or foreign (blank derives from country); vat_registered is yes or no (blank defaults to no). country defaults to NP, default_currency derives from country (NP -> NPR, IN -> INR, else USD), and contact_country defaults to the row country. pan_vat_no is the single shared PAN/VAT column for every role; a Nepal PAN/VAT is 9 digits when present and a foreign party keeps a loose tax id. website is a URL such as https://example.com. Emails are separated by semicolons (first is primary). contact_email_labels gives one label per email in the same order, each work, personal, billing or other; a billing-labelled email receives invoices. Write each phone as + and the country code, then the number (+977 9812345678), separate several numbers with semicolons, and give contact_phone_labels one label per phone in the same order (mobile, work, home or landline). contact_is_primary is yes or no; only one contact per organization is primary. The address is optional, but its line and city go together.',
  },
} as const satisfies Record<
  string,
  {
    kind: PartyImportKind;
    singular: string;
    plural: string;
    title: string;
    listHref: string;
    help: string;
    format: string;
  }
>;
export type ImportSlug = keyof typeof IMPORT_KINDS;

/** Old /imports/customers and /imports/vendors links land on the one master screen. */
export const importSlugOf = (value: string): ImportSlug | null =>
  value === 'parties' || value === 'customers' || value === 'vendors' ? 'parties' : null;

export const slugOfKind = (_kind: PartyImportKind): ImportSlug => 'parties';

/** The write grants that open the import screen and template: any one role's import grant. */
export const IMPORT_WRITE_GRANTS = [
  'customer.write',
  'vendor.write',
  'partners.write',
] as const satisfies readonly Permission[];

export function mayImport(grants: { has(permission: Permission): boolean }): boolean {
  return IMPORT_WRITE_GRANTS.some((permission) => grants.has(permission));
}

export const LIMITS_TEXT = `Up to ${(PARTY_IMPORT_MAX_BYTES / (1024 * 1024)).toString()} MB and ${PARTY_IMPORT_MAX_ROWS.toLocaleString('en-US')} rows per file, in .csv (UTF-8), .xlsx or .ods.`;

/** The master template: the 19-column header and one example row to overwrite. */
export function templateCsv(): string {
  return csvDocument([PARTY_IMPORT_COLUMNS, PARTY_IMPORT_EXAMPLE]);
}

/** The same master template as an .xlsx workbook: bold header row and one example row. */
export async function templateXlsx(): Promise<Buffer> {
  const header = PARTY_IMPORT_COLUMNS.map((value) => ({
    value,
    fontWeight: 'bold' as const,
  }));
  const example = PARTY_IMPORT_EXAMPLE.map((value) => ({ value }));
  return writeXlsxFile([header, example], { sheet: 'Parties' }).toBuffer();
}

export const requiredColumns = (): readonly string[] => PARTY_IMPORT_REQUIRED;
export const templateColumns = (): readonly string[] => PARTY_IMPORT_COLUMNS;
export const exampleRow = (): readonly string[] => PARTY_IMPORT_EXAMPLE;

export const STATUS_LABEL: Record<PartyImportRowStatus, string> = {
  valid: 'Ready to import',
  created: 'Created',
  duplicate: 'Already exists',
  error: 'Needs fixing',
};

export const PARTY_TYPE_LABELS: Record<PartyType, string> = {
  customer: 'Customer',
  vendor: 'Vendor',
  partner: 'Partner',
};

export const PARTY_KIND_LABELS: Record<PartyKind, string> = {
  company: 'Company',
  proprietor: 'Proprietor',
  foreign: 'Foreign',
};

export const NEAR_MATCH_REASON_LABELS: Record<PartyNearMatchReason, string> = {
  same_pan: 'Same PAN/VAT',
  same_email_domain: 'Same email domain',
  similar_name: 'Similar name',
};

export const RESOLUTION_LABELS: Record<PartyImportResolution, string> = {
  new: 'Create a new organization',
  attach: 'Attach this role and its contacts to the existing organization',
};

/** The value of a row's Q-7 choice control: `new` or `attach:<partyId>`. */
export function choiceValue(row: Pick<PartyImportRow, 'resolution' | 'targetPartyId'>): string {
  return row.resolution === 'attach' && row.targetPartyId !== undefined
    ? `attach:${row.targetPartyId}`
    : 'new';
}

/** The error report: one row per line that is not valid or created, with its problems, for the person to fix and re-upload. */
export function errorReportCsv(detail: PartyImportDetail): string {
  const lines = detail.rows.filter((row) => row.status === 'error' || row.status === 'duplicate');
  return csvDocument([
    ['Line', 'Name', 'PAN', 'Result', 'Problems'],
    ...lines.map((row) => [
      String(row.line),
      row.name,
      row.pan,
      STATUS_LABEL[row.status],
      row.issues
        .map((i) => (i.column === null ? i.message : `${i.column}: ${i.message}`))
        .join('; '),
    ]),
  ]);
}
