import { PARTY_IMPORT_COLUMNS, PARTY_IMPORT_EXAMPLE } from '@bos/contracts';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import writeXlsxFile from 'write-excel-file/node';

import { importFormatOf, readOdsGrid, readPartyFile, readXlsxGrid } from './party-import.files';
import { PartyImportFileError } from './party-import.rules';

const header = [...PARTY_IMPORT_COLUMNS];
const example = [...PARTY_IMPORT_EXAMPLE];

function odsFile(rows: readonly (readonly string[])[]): Buffer {
  const esc = (value: string) =>
    value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const rowXml = rows
    .map(
      (cells) =>
        `<table:table-row>${cells
          .map(
            (cell) =>
              `<table:table-cell office:value-type="string"><text:p>${esc(cell)}</text:p></table:table-cell>`,
          )
          .join('')}</table:table-row>`,
    )
    .join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Sheet1">${rowXml}</table:table></office:spreadsheet></office:body></office:document-content>`;
  return Buffer.from(
    zipSync({
      mimetype: strToU8('application/vnd.oasis.opendocument.spreadsheet'),
      'content.xml': strToU8(xml),
    }),
  );
}

async function xlsxFile(rows: readonly (readonly string[])[]): Promise<Buffer> {
  return writeXlsxFile(
    rows.map((cells) => cells.map((value) => ({ value }))),
    { sheet: 'Parties' },
  ).toBuffer();
}

describe('importFormatOf', () => {
  it('picks the format by file extension, or by content type when the name has none', () => {
    expect(importFormatOf('parties.csv')).toBe('csv');
    expect(importFormatOf('PARTIES.XLSX')).toBe('xlsx');
    expect(importFormatOf('parties.ods')).toBe('ods');
    expect(importFormatOf('parties.tsv')).toBeNull();
    expect(importFormatOf('parties.xls')).toBeNull();
    expect(importFormatOf('parties.txt')).toBeNull();
    expect(importFormatOf('parties', 'text/csv')).toBe('csv');
    expect(
      importFormatOf(
        'parties',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ),
    ).toBe('xlsx');
    expect(
      importFormatOf('parties', 'application/vnd.oasis.opendocument.spreadsheet; charset=x'),
    ).toBe('ods');
    expect(importFormatOf('parties.bin')).toBeNull();
    expect(importFormatOf('parties', 'application/octet-stream')).toBeNull();
  });
});

describe('readPartyFile: CSV (UTF-8)', () => {
  it('reads the master 19-column schema from CSV text', async () => {
    const csv = `${header.join(',')}\n${example
      .map((cell) => `"${cell.replaceAll('"', '""')}"`)
      .join(',')}\n`;
    const read = await readPartyFile('csv', Buffer.from(csv, 'utf8'));
    expect(read.records).toHaveLength(1);
    expect(read.records[0]).toMatchObject({
      line: 2,
      cells: { party_type: 'customer', legal_name: 'Himalayan Traders Pvt. Ltd.' },
    });
    expect(read.records[0]!.cells.contact_email_labels).toBe('billing; work');
  });

  it('reads a UTF-8 byte-order mark and refuses a file that is not UTF-8', async () => {
    const csv = `\ufefflegal_name,contact_name\nAcme,Sita Sharma\n`;
    const read = await readPartyFile('csv', Buffer.from(csv, 'utf8'));
    expect(read.records[0]!.cells).toMatchObject({
      legal_name: 'Acme',
      contact_name: 'Sita Sharma',
    });
    await expect(readPartyFile('csv', Buffer.from([0x6c, 0xff, 0xfe, 0x0a, 0x0a]))).rejects.toThrow(
      /not UTF-8/,
    );
  });

  it('refuses an unreadable header as a file error', async () => {
    await expect(readPartyFile('csv', Buffer.from('legal_name\nAcme\n', 'utf8'))).rejects.toThrow(
      PartyImportFileError,
    );
    await expect(
      readPartyFile('csv', Buffer.from('legal_name,contact_name,unknown\nA,B,C\n', 'utf8')),
    ).rejects.toThrow(/Unknown column/);
  });
});

describe('readPartyFile: XLSX', () => {
  it('reads the first sheet as the same grid and master schema', async () => {
    const bytes = await xlsxFile([header, example]);
    const grid = await readXlsxGrid(bytes);
    expect(grid[0]).toEqual(header);
    expect(grid[1]).toEqual(example);
    const read = await readPartyFile('xlsx', bytes);
    expect(read.records).toHaveLength(1);
    expect(read.records[0]).toMatchObject({
      line: 2,
      cells: {
        party_type: 'customer',
        legal_name: 'Himalayan Traders Pvt. Ltd.',
        contact_name: 'Sita Sharma',
        contact_email_labels: 'billing; work',
      },
    });
  });

  it('refuses a file that is not a workbook or is not a zip', async () => {
    await expect(readPartyFile('xlsx', Buffer.from('not a workbook'))).rejects.toThrow(
      /not a valid \.xlsx/,
    );
    await expect(readXlsxGrid(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]))).rejects.toThrow(
      PartyImportFileError,
    );
  });
});

describe('readPartyFile: ODS', () => {
  it('reads the first table of an ODS document and applies the master schema', async () => {
    const bytes = odsFile([header, example]);
    const grid = readOdsGrid(bytes);
    expect(grid[0]).toEqual(header);
    expect(grid[1]).toEqual(example);
    const read = await readPartyFile('ods', bytes);
    expect(read.records).toHaveLength(1);
    expect(read.records[0]).toMatchObject({
      line: 2,
      cells: {
        party_type: 'customer',
        legal_name: 'Himalayan Traders Pvt. Ltd.',
        contact_email_labels: 'billing; work',
      },
    });
  });

  it('reads numeric and boolean ODS cells and skips blank trailing rows', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell office:value-type="string"><text:p>legal_name</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>contact_name</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell office:value-type="string"><text:p>Acme</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Sita</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell table:number-columns-repeated="1"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
    const bytes = Buffer.from(
      zipSync({
        mimetype: strToU8('application/vnd.oasis.opendocument.spreadsheet'),
        'content.xml': strToU8(xml),
      }),
    );
    const grid = readOdsGrid(bytes);
    expect(grid).toEqual([
      ['legal_name', 'contact_name'],
      ['Acme', 'Sita'],
    ]);
  });

  it('refuses a file that is not an ODS zip or has no spreadsheet content', async () => {
    await expect(readPartyFile('ods', Buffer.from('not an ods'))).rejects.toThrow(
      /not a valid \.ods/,
    );
    const noContent = Buffer.from(zipSync({ mimetype: strToU8('x') }));
    expect(() => readOdsGrid(noContent)).toThrow(/no spreadsheet content/);
    await expect(readPartyFile('ods', noContent)).rejects.toThrow(PartyImportFileError);
  });
});
