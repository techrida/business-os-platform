import { inflateRawSync } from 'node:zlib';

import { PARTY_IMPORT_COLUMNS, PARTY_IMPORT_EXAMPLE } from '@bos/contracts';
import { beforeEach, expect, it, vi } from 'vitest';

import { csvCell } from '@/lib/csv';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const grants = vi.hoisted(() => ({ live: undefined as Map<string, string> | undefined }));
vi.mock('@/lib/grants', async () => {
  const { DEFAULT_ROLE_PERMISSIONS } = await import('@bos/contracts');
  return {
    getGrants: (s: { roles: string[] }) =>
      Promise.resolve(
        grants.live ??
          new Map(
            s.roles.flatMap((r) =>
              Object.entries(DEFAULT_ROLE_PERMISSIONS[r as keyof typeof DEFAULT_ROLE_PERMISSIONS]),
            ),
          ),
      ),
    hasGrant: (g: Map<string, string>, p: string) => g.has(p),
  };
});

const { GET } = await import('./route');
const sales: Session = {
  id: 'A'.repeat(43),
  sub: 'u1',
  orgId: 'o1',
  orgKind: 'staff',
  roles: ['sales'],
  accessToken: 't',
  accessExp: 2_000_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};
const req = (query = '') => new Request(`https://app.test/imports/template${query}`);

/** Reads the text entries of an .xlsx (zip) workbook, enough to check the template cells in a test. */
function unzipText(buffer: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a zip archive');
  const count = buffer.readUInt16LE(eocd + 10);
  let at = buffer.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip central entry');
    const method = buffer.readUInt16LE(at + 10);
    const compressed = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const localAt = buffer.readUInt32LE(at + 42);
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const localName = buffer.readUInt16LE(localAt + 26);
    const localExtra = buffer.readUInt16LE(localAt + 28);
    const start = localAt + 30 + localName + localExtra;
    const data = buffer.subarray(start, start + compressed);
    entries.set(name, (method === 0 ? data : inflateRawSync(data)).toString('utf8'));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** The cell text of one worksheet row, resolving shared strings. */
function sheetRow(buffer: Buffer, row: number): string[] {
  const files = unzipText(buffer);
  const shared = [...(files.get('xl/sharedStrings.xml') ?? '').matchAll(/<t[^>]*>(.*?)<\/t>/g)].map(
    (match) => match[1] ?? '',
  );
  const sheet = files.get('xl/worksheets/sheet1.xml') ?? '';
  const content = new RegExp(`<row r="${row}">(.*?)</row>`).exec(sheet)?.[1] ?? '';
  return [...content.matchAll(/<c [^>]*t="s"[^>]*><v>(\d+)<\/v><\/c>/g)].map(
    (match) => shared[Number(match[1])] ?? '',
  );
}

beforeEach(() => {
  grants.live = undefined;
  getSession.mockResolvedValue(sales);
});

it('allows a role with any write grant and refuses one with none', async () => {
  expect((await GET(req())).status).toBe(200);
  grants.live = new Map();
  expect((await GET(req())).status).toBe(403);
  for (const grant of ['customer.write', 'vendor.write', 'partners.write']) {
    grants.live = new Map([[grant, 'all']]);
    expect((await GET(req())).status).toBe(200);
  }
  getSession.mockResolvedValue(null);
  expect((await GET(req())).status).toBe(401);
});

it('downloads the one master CSV template with 19 headers and the example row', async () => {
  grants.live = new Map([
    ['customer.write', 'all'],
    ['vendor.write', 'all'],
  ]);
  const res = await GET(req());
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  expect(res.headers.get('content-disposition')).toBe(
    'attachment; filename="parties-import-template.csv"',
  );
  expect(res.headers.get('cache-control')).toBe('no-store');
  const text = (await res.text()).replace('\ufeff', '');
  const [header, example] = text.trim().split('\r\n');
  expect(PARTY_IMPORT_COLUMNS).toHaveLength(19);
  expect(PARTY_IMPORT_COLUMNS[18]).toBe('contact_email_labels');
  expect(header).toBe(PARTY_IMPORT_COLUMNS.map((c) => `"${c}"`).join(','));
  expect(example).toBe(PARTY_IMPORT_EXAMPLE.map((c) => csvCell(c)).join(','));
  expect(example?.split('","')).toHaveLength(19);
});

it('downloads the same 19-column template as .xlsx and refuses unknown formats', async () => {
  grants.live = new Map([
    ['customer.write', 'all'],
    ['vendor.write', 'all'],
  ]);
  const res = await GET(req('?format=xlsx'));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  expect(res.headers.get('content-disposition')).toBe(
    'attachment; filename="parties-import-template.xlsx"',
  );
  const bytes = Buffer.from(await res.arrayBuffer());
  expect(bytes.byteLength).toBeGreaterThan(100);
  expect(bytes.subarray(0, 2).toString('utf8')).toBe('PK');
  expect(sheetRow(bytes, 1)).toEqual([...PARTY_IMPORT_COLUMNS]);
  expect(sheetRow(bytes, 2)).toEqual([...PARTY_IMPORT_EXAMPLE]);
  expect((await GET(req('?format=pdf'))).status).toBe(400);
});
