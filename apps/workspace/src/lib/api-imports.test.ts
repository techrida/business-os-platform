import {
  type PartyImportBatch,
  type PartyImportDetail,
  type ResolvePartyImportRowBody,
} from '@bos/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import { __resetEnvForTests } from '@/lib/env';
import type { Session } from '@/lib/session';

import {
  commitImport,
  contentTypeOfImportFile,
  getImport,
  importFailureMessage,
  listImports,
  previewImport,
  resolveImportRow,
} from './api-imports';

vi.mock('server-only', () => ({}));

const session: Session = {
  id: 'A'.repeat(43),
  sub: 'user-1',
  orgId: '11111111-1111-4111-8111-111111111111',
  orgKind: 'staff',
  roles: ['sales'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const batch: PartyImportBatch = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'party',
  status: 'previewed',
  fileName: 'people.xlsx',
  rowCount: 2,
  validCount: 2,
  createdCount: 0,
  duplicateCount: 0,
  errorCount: 0,
  createdByUserId: '22222222-2222-4222-8222-222222222222',
  createdAt: '2026-11-21T04:00:00.000Z',
  committedAt: null,
};

const detail: PartyImportDetail = {
  ...batch,
  rows: [{ line: 2, name: 'Acme', pan: null, status: 'valid', issues: [] }],
};

const fetchMock = vi.fn<typeof fetch>();
const answer = (body: unknown, status = 200): void => {
  fetchMock.mockImplementationOnce(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status })),
  );
};

const urlText = (input: RequestInfo | URL): string => {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
};
const stringBody = (init: RequestInit): string => {
  if (typeof init.body !== 'string') throw new Error('expected a string body');
  return init.body;
};
const lastCall = (): { url: string; init: RequestInit; headers: Headers } => {
  const [input, init] = fetchMock.mock.calls.at(-1)!;
  return { url: urlText(input), init: init ?? {}, headers: new Headers(init?.headers) };
};

beforeEach(() => {
  vi.stubEnv('API_INTERNAL_URL', 'http://api:3001');
  for (const [k, v] of Object.entries({
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'client-123',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'proj-42',
    WORKSPACE_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://valkey.test:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  })) {
    vi.stubEnv(k, v);
  }
  __resetEnvForTests();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the import client', () => {
  it('maps upload extensions to the API content types', () => {
    expect(contentTypeOfImportFile('people.csv')).toBe('text/csv');
    expect(contentTypeOfImportFile('people.XLSX')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(contentTypeOfImportFile('people.ods')).toBe(
      'application/vnd.oasis.opendocument.spreadsheet',
    );
    expect(contentTypeOfImportFile('people')).toBe('text/csv');
  });

  it('uploads raw bytes to POST /v1/imports with the filename and format content type', async () => {
    answer(detail, 201);
    const bytes = new Uint8Array([0x50, 0x4b, 3, 4]).buffer;
    await expect(previewImport(session, 'people.xlsx', bytes)).resolves.toEqual(detail);
    const { url, init, headers } = lastCall();
    expect(url).toBe('http://api:3001/v1/imports?filename=people.xlsx');
    expect(init.method).toBe('POST');
    expect(headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(headers.get('authorization')).toBe('Bearer eyJ.secret-access-token.sig');
    expect(new Uint8Array(await new Response(init.body).arrayBuffer())).toEqual(
      new Uint8Array(bytes),
    );

    answer(detail, 201);
    await previewImport(session, 'people.ods', bytes);
    expect(lastCall().headers.get('content-type')).toBe(
      'application/vnd.oasis.opendocument.spreadsheet',
    );
    expect(lastCall().url).toBe('http://api:3001/v1/imports?filename=people.ods');

    answer(detail, 201);
    await previewImport(session, 'people.csv', bytes);
    expect(lastCall().headers.get('content-type')).toBe('text/csv');
  });

  it('persists a Q-7 row choice, commits, reads and lists through the API', async () => {
    answer(detail);
    const choice: ResolvePartyImportRowBody = {
      line: 2,
      resolution: 'attach',
      targetPartyId: '44444444-4444-4444-8444-444444444444',
    };
    await resolveImportRow(session, '11111111-1111-4111-8111-111111111111', choice);
    let call = lastCall();
    expect(call.url).toBe(
      'http://api:3001/v1/imports/11111111-1111-4111-8111-111111111111/resolution',
    );
    expect(call.init.method).toBe('POST');
    expect(call.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(stringBody(call.init))).toEqual(choice);

    answer(detail);
    await resolveImportRow(session, 'a/b', { line: 3, resolution: 'new' });
    call = lastCall();
    expect(call.url).toBe('http://api:3001/v1/imports/a%2Fb/resolution');
    expect(JSON.parse(stringBody(call.init))).toEqual({ line: 3, resolution: 'new' });

    answer({ ...detail, status: 'committed' });
    await commitImport(session, '11111111-1111-4111-8111-111111111111');
    call = lastCall();
    expect(call.url).toBe('http://api:3001/v1/imports/11111111-1111-4111-8111-111111111111/commit');
    expect(call.init.method).toBe('POST');

    answer(detail);
    await getImport(session, '11111111-1111-4111-8111-111111111111');
    call = lastCall();
    expect(call.url).toBe('http://api:3001/v1/imports/11111111-1111-4111-8111-111111111111');
    expect(call.init.method ?? 'GET').toBe('GET');

    answer([batch]);
    await expect(listImports(session)).resolves.toEqual([batch]);
    expect(lastCall().url).toBe('http://api:3001/v1/imports');

    answer([batch]);
    await expect(listImports(session, 'party')).resolves.toEqual([batch]);
    expect(lastCall().url).toBe('http://api:3001/v1/imports?kind=party');
  });

  it('throws a 502 on a body that breaks the contract, and an ApiError carrying the refusal', async () => {
    answer({ nope: true }, 200);
    await expect(previewImport(session, 'people.csv', new ArrayBuffer(0))).rejects.toMatchObject({
      status: 502,
    });
    const refusal = {
      error: { code: 'bad_request', message: 'The column "x" is missing', correlationId: 'c1' },
    };
    answer(refusal, 400);
    await expect(previewImport(session, 'people.csv', new ArrayBuffer(0))).rejects.toMatchObject({
      status: 400,
      body: refusal,
    });
  });

  it("shows the import API's own screen-written refusal for file and conflict states", () => {
    const body = (message: string) => ({
      error: { code: 'bad_request', message, correlationId: 'c1' },
    });
    expect(importFailureMessage(new ApiError(400, 'bad', body('The column "x" is missing')))).toBe(
      'The column "x" is missing',
    );
    expect(
      importFailureMessage(
        new ApiError(409, 'conflict', body('This import is already committed.')),
      ),
    ).toBe('This import is already committed.');
    expect(importFailureMessage(new ApiError(404, 'missing', body('Import not found')))).toBe(
      'Import not found',
    );
    expect(importFailureMessage(new ApiError(415, 'type', body('Upload a .csv file.')))).toBe(
      'Upload a .csv file.',
    );
    const other = new ApiError(502, 'down');
    expect(importFailureMessage(other)).not.toBe('');
    expect(
      importFailureMessage(
        new ApiError(502, 'down', body('The upstream refused with its own text')),
      ),
    ).not.toBe('The upstream refused with its own text');
  });
});
