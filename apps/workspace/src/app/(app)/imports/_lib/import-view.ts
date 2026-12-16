import {
  PARTY_IMPORT_COLUMNS,
  PARTY_IMPORT_EXAMPLE,
  PARTY_IMPORT_MAX_BYTES,
  PARTY_IMPORT_MAX_ROWS,
  PARTY_IMPORT_REQUIRED,
  type PartyImportDetail,
  type PartyImportKind,
  type PartyImportRowStatus,
} from '@bos/contracts';
import writeXlsxFile from 'write-excel-file/node';

import { csvDocument } from '@/lib/csv';

/**
 * The one master customer/vendor import screen. Every row has a party_type (customer | vendor), so there is one
 * column list, one set of cell rules and one CSV/XLSX template. `parties` is the URL/report word for old links.
 */
export const IMPORT_KINDS = {
  parties: {
    kind: 'party' as const,
    singular: 'party',
    plural: 'parties',
    title: 'Import parties from a spreadsheet',
    listHref: '/imports',
    grant: 'customer.write',
    help: 'One master schema for customers and vendors: every row names party_type (customer or vendor) and legal_name. Only those two are required. Rows with the same party_type and legal_name add contacts to the same organization; fill industry for customers only, kind and vat_registered for vendors only. A row for an organization already on file adds a contact; a contact already there is skipped, so uploading the same file twice creates nothing the second time.',
    format:
      'Formats: .csv (UTF-8), .xlsx or .ods (first sheet), all with the same 18 columns. party_type is customer or vendor. country defaults to NP; contact_country defaults to the row country, then NP. Emails are separated by semicolons (first is primary). Write each phone as + and the country code, then the number (+977 9812345678), separate several with semicolons, and give contact_phone_labels one label per phone in the same order (mobile, work, home or landline). contact_is_primary is yes or no; only one contact per organization is primary. pan_vat_no is the single shared PAN/VAT column for every party type (optional in this import); a Nepal PAN/VAT is 9 digits when present and a foreign party keeps a loose tax id. kind is company, sole_proprietor, individual or foreign (blank defaults company); vat_registered is yes or no (blank defaults no). industry is customer-only; filling vendor-only columns on a customer row (or industry on a vendor row) is an error. Website is a URL such as https://example.com; default_currency is NPR, INR or USD.',
  },
} as const satisfies Record<
  string,
  {
    kind: PartyImportKind;
    singular: string;
    plural: string;
    title: string;
    listHref: string;
    grant: string;
    help: string;
    format: string;
  }
>;
export type ImportSlug = keyof typeof IMPORT_KINDS;

/** Old /imports/customers and /imports/vendors links land on the one master screen. */
export const importSlugOf = (value: string): ImportSlug | null =>
  value === 'parties' || value === 'customers' || value === 'vendors' ? 'parties' : null;

export const slugOfKind = (_kind: PartyImportKind): ImportSlug => 'parties';

export const LIMITS_TEXT = `Up to ${(PARTY_IMPORT_MAX_BYTES / (1024 * 1024)).toString()} MB and ${PARTY_IMPORT_MAX_ROWS.toLocaleString('en-US')} rows per file, in .csv (UTF-8), .xlsx or .ods.`;

/** The master template: the 18-column header and one example row to overwrite. */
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
