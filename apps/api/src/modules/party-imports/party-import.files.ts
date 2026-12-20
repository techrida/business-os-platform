// Spreadsheet readers for the unified 19-column party import (0981): .csv (UTF-8 text), .xlsx (read-excel-file) and
// .ods (the first sheet's content.xml, unzipped with fflate and parsed with fast-xml-parser). Every format is
// converted to the same string[][] grid, so header checks, aliases, cell rules and row errors are the same for all.
import { XMLParser } from 'fast-xml-parser';
import { unzipSync } from 'fflate';
import { readSheet } from 'read-excel-file/node';

import {
  readPartyCsv,
  readPartyTable,
  PartyImportFileError,
  type ReadCsv,
} from './party-import.rules';

export const PARTY_IMPORT_FORMATS = ['csv', 'xlsx', 'ods'] as const;
export type PartyImportFormat = (typeof PARTY_IMPORT_FORMATS)[number];

/** The spreadsheet's first sheet as a grid, with cell repeat/blank cleanup and a hard XML size cap. */
const MAX_ODS_XML_BYTES = 20 * 1024 * 1024;
const MAX_SPREADSHEET_COLUMNS = 512;
const MAX_SPREADSHEET_ROWS = 20_000;

/** The format named by the uploaded file extension, or by a content type when the name has none. */
export function importFormatOf(fileName: string, contentType?: string): PartyImportFormat | null {
  const lower = fileName.trim().toLowerCase();
  const extension = /\.([a-z0-9]+)$/.exec(lower)?.[1];
  if (extension === 'csv') return 'csv';
  if (extension === 'xlsx') return 'xlsx';
  if (extension === 'ods') return 'ods';
  if (extension !== undefined && extension !== '') {
    if (extension === 'tsv' || extension === 'txt' || extension === 'xls') return null;
  }
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase();
  if (type === 'text/csv') return 'csv';
  if (type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return 'xlsx';
  if (type === 'application/vnd.oasis.opendocument.spreadsheet') return 'ods';
  return null;
}

/** Converts a spreadsheet cell value to the canonical import text. */
function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  // Rich text / hyperlink cells from read-excel-file may be objects carrying text.
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of ['text', 'value', 'result', 'richText']) {
      if (record[key] !== undefined) return cellText(record[key]);
    }
  }
  return '';
}

/** Trims trailing empty rows and each row's trailing empty cells, refusing absurdly large sheets. */
function tidyGrid(rows: readonly (readonly unknown[])[]): string[][] {
  const grid: string[][] = [];
  for (const row of rows) {
    if (grid.length >= MAX_SPREADSHEET_ROWS)
      throw new PartyImportFileError(
        `The spreadsheet has more than ${MAX_SPREADSHEET_ROWS} rows. Use at most 2,000 data rows.`,
      );
    const cells = row.map(cellText);
    if (cells.length > MAX_SPREADSHEET_COLUMNS)
      throw new PartyImportFileError('The spreadsheet has too many columns. Use the template.');
    while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
    grid.push(cells);
  }
  while (grid.length > 0 && (grid[grid.length - 1] ?? []).every((cell) => cell.trim() === ''))
    grid.pop();
  return grid;
}

/** Reads the first sheet of an .xlsx file as a grid. */
export async function readXlsxGrid(bytes: Uint8Array): Promise<string[][]> {
  try {
    const rows = await readSheet(Buffer.from(bytes), 1);
    return tidyGrid(rows);
  } catch (error) {
    if (error instanceof PartyImportFileError) throw error;
    throw new PartyImportFileError(
      'The .xlsx file could not be read. Save it as a current Excel workbook (.xlsx) and upload it again.',
    );
  }
}

interface OdsNode {
  [key: string]: unknown;
}

/** The text of an ODS paragraph/span subtree (preserveOrder shape), including <text:s/> spaces and tabs. */
function odsText(nodes: unknown): string {
  if (!Array.isArray(nodes)) return typeof nodes === 'string' ? nodes : '';
  let out = '';
  for (const raw of nodes) {
    if (typeof raw === 'string') {
      out += raw;
      continue;
    }
    if (typeof raw !== 'object' || raw === null) continue;
    const node = raw as OdsNode;
    const entries = Object.entries(node).filter(([key]) => key !== ':@');
    for (const [key, value] of entries) {
      if (key === '#text') {
        out += typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
        continue;
      }
      if (key === 's') {
        const attrs = (node[':@'] ?? {}) as Record<string, unknown>;
        const count = Number(attrs['c'] ?? attrs['number'] ?? 1);
        out += ' '.repeat(Number.isFinite(count) && count > 0 ? Math.min(count, 1000) : 1);
        continue;
      }
      if (key === 'tab') {
        out += '\t';
        continue;
      }
      if (key === 'line-break') {
        out += '\n';
        continue;
      }
      out += odsText(value);
    }
  }
  return out;
}

function attr(node: OdsNode, name: string): string | undefined {
  const attrs = node[':@'] as Record<string, unknown> | undefined;
  const value = attrs?.[name];
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : undefined;
}

function odsCellValue(node: OdsNode): string {
  const content = node['table-cell'] ?? node['covered-table-cell'];
  if (!Array.isArray(content)) return '';
  // `preserveOrder` gives every child as a node object. Collect paragraphs' text.
  const paragraphs: string[] = [];
  for (const child of content) {
    if (typeof child !== 'object' || child === null) continue;
    const kid = child as OdsNode;
    for (const [key, value] of Object.entries(kid)) {
      if (key === 'p') paragraphs.push(odsText(value));
      else if (key === '#text') paragraphs.push(typeof value === 'string' ? value : '');
    }
  }
  const text = paragraphs.join('\n').replace(/\r\n?/g, '\n');
  if (text !== '') return text;
  // Numeric/date/boolean cells may carry only office:value / office:date-value / office:boolean-value.
  const valueType = attr(node, 'value-type');
  if (valueType === 'boolean') return attr(node, 'boolean-value') === 'true' ? 'true' : 'false';
  return attr(node, 'date-value') ?? attr(node, 'value') ?? attr(node, 'string-value') ?? '';
}

/** Reads the first table of an .ods document as a grid, expanding repeated rows/cells safely. */
export function readOdsGrid(bytes: Uint8Array): string[][] {
  let files: Record<string, Uint8Array>;
  try {
    let tooBig = false;
    files = unzipSync(bytes, {
      filter: (file) => {
        if (file.name !== 'content.xml') return false;
        if (file.originalSize > MAX_ODS_XML_BYTES) tooBig = true;
        return true;
      },
    });
    if (tooBig) throw new PartyImportFileError('The .ods spreadsheet is too large to read.');
  } catch (error) {
    if (error instanceof PartyImportFileError) throw error;
    throw new PartyImportFileError(
      'The .ods file could not be read. Save it as an OpenDocument spreadsheet (.ods) and upload it again.',
    );
  }
  const raw = files['content.xml'];
  if (raw === undefined)
    throw new PartyImportFileError(
      'The .ods file has no spreadsheet content. Save it again and upload it.',
    );
  let document: OdsNode;
  try {
    const parser = new XMLParser({
      preserveOrder: true,
      ignoreAttributes: false,
      attributeNamePrefix: '',
      removeNSPrefix: true,
      parseTagValue: false,
      trimValues: false,
    });
    const parsed = parser.parse(Buffer.from(raw).toString('utf8')) as OdsNode[];
    if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('empty ODS document');
    document = { root: parsed };
  } catch (error) {
    if (error instanceof PartyImportFileError) throw error;
    throw new PartyImportFileError('The .ods spreadsheet could not be read.');
  }

  // Find the first table:table element anywhere in the preserveOrder tree.
  let table: unknown;
  const findTable = (nodes: unknown): void => {
    if (table !== undefined || !Array.isArray(nodes)) return;
    for (const rawNode of nodes) {
      if (typeof rawNode !== 'object' || rawNode === null) continue;
      const node = rawNode as OdsNode;
      for (const [key, value] of Object.entries(node)) {
        if (key === 'table' && node[':@'] !== undefined) {
          // The root `table` element is the first worksheet table.
          table = value;
          return;
        }
        if (key !== ':@') findTable(value);
        if (table !== undefined) return;
      }
    }
  };
  findTable(document.root);
  if (!Array.isArray(table))
    throw new PartyImportFileError(
      'The .ods file has no worksheet. Save it with one sheet and upload it again.',
    );

  const rows: string[][] = [];
  const pushRow = (row: string[]) => {
    rows.push(row);
    if (rows.length > MAX_SPREADSHEET_ROWS + 100)
      throw new PartyImportFileError(
        `The spreadsheet has more than ${MAX_SPREADSHEET_ROWS} rows. Use at most 2,000 data rows.`,
      );
  };
  const visitRows = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const rawNode of nodes) {
      if (typeof rawNode !== 'object' || rawNode === null) continue;
      const node = rawNode as OdsNode;
      for (const [key, value] of Object.entries(node)) {
        if (key === 'table-row') {
          const rowRepeatRaw = Number(attr(node, 'number-rows-repeated') ?? 1);
          const rowRepeat =
            Number.isFinite(rowRepeatRaw) && rowRepeatRaw > 0 ? Math.floor(rowRepeatRaw) : 1;
          const row: string[] = [];
          const children = Array.isArray(value) ? value : [];
          let col = 0;
          let nonEmpty = false;
          let maxNonEmptyCol = -1;
          for (const rawCell of children) {
            if (typeof rawCell !== 'object' || rawCell === null) continue;
            const cell = rawCell as OdsNode;
            const cellKey = Object.keys(cell).find(
              (k) => k === 'table-cell' || k === 'covered-table-cell',
            );
            if (cellKey === undefined) continue;
            const repeatRaw = Number(attr(cell, 'number-columns-repeated') ?? 1);
            const repeat = Number.isFinite(repeatRaw) && repeatRaw > 0 ? Math.floor(repeatRaw) : 1;
            const text = cellKey === 'covered-table-cell' ? '' : odsCellValue(cell);
            if (text !== '') {
              nonEmpty = true;
              if (col + repeat > MAX_SPREADSHEET_COLUMNS)
                throw new PartyImportFileError(
                  'The spreadsheet has too many columns. Use the template.',
                );
              for (let i = 0; i < repeat; i += 1) row[col + i] = text;
              maxNonEmptyCol = Math.max(maxNonEmptyCol, col + repeat - 1);
            }
            col += repeat;
            if (col > MAX_SPREADSHEET_COLUMNS && nonEmpty)
              throw new PartyImportFileError(
                'The spreadsheet has too many columns. Use the template.',
              );
          }
          if (nonEmpty) {
            const trimmed = row.slice(0, maxNonEmptyCol + 1).map((cell) => cell ?? '');
            // Repeated non-empty rows are rare; keep them all up to the row cap.
            if (rowRepeat > MAX_SPREADSHEET_ROWS)
              throw new PartyImportFileError(
                `The spreadsheet has more than ${MAX_SPREADSHEET_ROWS} rows. Use at most 2,000 data rows.`,
              );
            for (let i = 0; i < rowRepeat; i += 1) pushRow([...trimmed]);
          } else if (rowRepeat <= MAX_SPREADSHEET_ROWS) {
            // Keep a single empty row as a separator only when it is repeated a small number of times; huge repeat
            // counts are trailing blank rows most spreadsheet apps write.
            for (let i = 0; i < Math.min(rowRepeat, 1); i += 1) pushRow([]);
          }
          if (rows.length > MAX_SPREADSHEET_ROWS + 100)
            throw new PartyImportFileError(
              `The spreadsheet has more than ${MAX_SPREADSHEET_ROWS} rows. Use at most 2,000 data rows.`,
            );
        } else if (key !== ':@') {
          visitRows(value);
        }
      }
    }
  };
  visitRows(table);
  return tidyGrid(rows);
}

/**
 * Reads any supported upload into the party import's checked records. CSV is UTF-8 text; xlsx/ods are binary.
 * Throws PartyImportFileError for a malformed or unreadable file (the service turns it into a 400).
 */
export async function readPartyFile(
  format: PartyImportFormat,
  bytes: Uint8Array,
): Promise<ReadCsv> {
  if (format === 'csv') {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new PartyImportFileError(
        'The file is not UTF-8. Save it as "CSV UTF-8" and upload it again.',
      );
    }
    return readPartyCsv(text);
  }
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b)
    throw new PartyImportFileError(
      format === 'xlsx'
        ? 'The file is not a valid .xlsx workbook.'
        : 'The file is not a valid .ods spreadsheet.',
    );
  const grid = format === 'xlsx' ? await readXlsxGrid(bytes) : readOdsGrid(bytes);
  return readPartyTable(grid);
}
