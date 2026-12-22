import type { PartyImportDetail } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const notFoundError = new Error('NEXT_NOT_FOUND');
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw notFoundError;
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
const guard = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => guard);
const api = vi.hoisted(() => ({
  getImport: vi.fn(),
  commitImport: vi.fn(),
  resolveImportRow: vi.fn(),
}));
vi.mock('@/lib/api-imports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-imports')>()),
  ...api,
}));

const { default: ResultPage } = await import('./page');
const { commitImportAction, resolveImportRowAction } = await import('./actions');
const ID = '11111111-1111-4111-8111-111111111111';
const MATCH = '44444444-4444-4444-8444-444444444444';
const base: PartyImportDetail = {
  id: ID,
  kind: 'party',
  status: 'previewed',
  fileName: 'people.csv',
  rowCount: 4,
  validCount: 1,
  createdCount: 0,
  duplicateCount: 1,
  errorCount: 2,
  createdByUserId: '22222222-2222-4222-8222-222222222222',
  createdAt: '2026-11-21T04:00:00.000Z',
  committedAt: null,
  rows: [
    {
      line: 2,
      name: 'Good Co',
      pan: '123456789',
      status: 'valid',
      issues: [],
      nearMatches: [
        {
          partyId: MATCH,
          code: 'PTY-LEGACY-000001',
          legalName: 'Good Co Existing',
          panVatNo: '123456789',
          roles: ['customer'],
          reason: 'same_pan',
        },
      ],
    },
    {
      line: 3,
      name: '',
      pan: null,
      status: 'error',
      issues: [{ column: 'legal_name', message: 'legal name is required' }],
    },
    {
      line: 4,
      name: 'Bad Mail',
      pan: null,
      status: 'error',
      issues: [{ column: 'contact_email', message: 'contact email is not a valid email address' }],
    },
    {
      line: 5,
      name: 'Twin',
      pan: '987654321',
      status: 'duplicate',
      issues: [{ column: null, message: 'Already exists in this company, so it is skipped' }],
    },
  ],
};
const render = async (searchParams: { error?: string } = {}, id = ID) =>
  renderToStaticMarkup(
    await ResultPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve(searchParams),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireStaffSession.mockResolvedValue({ accessToken: 't' });
  api.getImport.mockResolvedValue(base);
});

it('shows concise preview copy, header info tooltip trigger, sorted rows, contact/extra fields and grouped near-match choice', async () => {
  const html = await render();
  expect(guard.requireStaffSession).toHaveBeenCalledWith(`/imports/result/${ID}`);
  expect(html).toContain('Review the choices and import');
  expect(html).not.toContain('Nothing has been created yet');
  expect(html).toContain('aria-label="How each row is imported"');
  expect(html).toContain('aria-label="About this preview"');
  expect(html).not.toContain('>Rows<');
  expect(html).not.toContain('>How each row is imported<');
  expect(html).toContain('Import 1 row');
  expect(html).toContain('Contact');
  expect(html).toContain('Email labels');
  expect(html).toContain('Currency');
  expect(html).toContain('legal name: legal name is required');
  expect(html).toContain('contact email: contact email is not a valid email address');
  expect(html).toContain('Already exists in this company');
  expect(html).toContain('(no name)');
  expect(html).toContain('Possible existing organization (near match):');
  expect(html).toContain('Good Co Existing');
  expect(html).toContain('PTY-LEGACY-000001');
  expect(html).toContain('Same PAN/VAT');
  expect(html).toContain('Roles: Customer');
  expect(html).toContain('PAN/VAT 123456789');
  expect(html).toContain('Choice for line 2');
  expect(html).toContain('Create a new organization (new)');
  expect(html).toContain(`Attach to Good Co Existing (PTY-LEGACY-000001) (attach)`);
  expect(html).toContain(`value="attach:${MATCH}"`);
  expect(html).toContain('Save choice');
  expect(html).toContain(`/imports/result/${ID}/errors`);
  expect(html.match(/<form/g)).toHaveLength(2);
});

it('shows only one choice control for repeated near-match rows of the same organization', async () => {
  const nmbMatch = {
    partyId: MATCH,
    code: 'PTY-LEGACY-000002',
    legalName: 'Nepal Investment Mega Bank Limited (NIMB)',
    panVatNo: null,
    roles: ['customer' as const],
    reason: 'similar_name' as const,
  };
  api.getImport.mockResolvedValue({
    ...base,
    validCount: 2,
    rows: [
      {
        line: 129,
        name: 'NMB Bank Limited',
        pan: null,
        status: 'valid',
        issues: [],
        nearMatches: [nmbMatch],
        fields: { contact_name: 'One Contact', party_type: 'customer' },
      },
      {
        line: 130,
        name: 'NMB Bank Limited',
        pan: null,
        status: 'valid',
        issues: [],
        nearMatches: [nmbMatch],
        fields: { contact_name: 'Two Contact', party_type: 'vendor' },
      },
    ],
  });
  const html = await render();
  expect(html).toContain('One Contact');
  expect(html).toContain('Two Contact');
  expect(html).toContain('Applies to lines 129, 130');
  expect(html).toContain('Same organization as line 129');
  expect(html).toContain('Choice for line 129');
  expect(html).not.toContain('Choice for line 130');
  expect(html.match(/Save choice/g)).toHaveLength(1);
});

it('shows the saved attach or new choice on the row', async () => {
  api.getImport.mockResolvedValue({
    ...base,
    rows: base.rows.map((row) =>
      row.line === 2 ? { ...row, resolution: 'attach' as const, targetPartyId: MATCH } : row,
    ),
  });
  let html = await render();
  expect(html).toContain(
    'Choice saved: Attach this role and its contacts to the existing organization',
  );
  expect(html).toContain('Good Co Existing (PTY-LEGACY-000001)');
  api.getImport.mockResolvedValue({
    ...base,
    rows: base.rows.map((row) => (row.line === 2 ? { ...row, resolution: 'new' as const } : row)),
  });
  html = await render();
  expect(html).toContain('Choice saved: Create a new organization');
});

it('after the commit shows the created count and no import or choice form, and keeps the error report', async () => {
  api.getImport.mockResolvedValue({
    ...base,
    status: 'committed',
    validCount: 0,
    createdCount: 1,
    committedAt: '2026-11-21T05:00:00.000Z',
    rows: base.rows.map((r) => (r.status === 'valid' ? { ...r, status: 'created' as const } : r)),
  });
  const html = await render();
  expect(html).toContain('Imported people.csv');
  expect(html).toContain('Rows created');
  expect(html).not.toContain('<form');
  expect(html).toContain('Download the error report');
  expect(html).toContain('Back to imports');
});

it('says so when no row is ready, and offers no import', async () => {
  api.getImport.mockResolvedValue({
    ...base,
    validCount: 0,
    rows: base.rows.map((row) => (row.line === 2 ? { ...row, nearMatches: undefined } : row)),
  });
  const html = await render();
  expect(html).toContain('No row is ready to import');
  expect(html).not.toContain('<form');
});

it('shows a refusal the commit left in the URL, and a 404 from the API is a not-found page', async () => {
  expect(await render({ error: 'Something went wrong' })).toContain('Something went wrong');
  api.getImport.mockRejectedValue(new ApiError(404, 'nope'));
  await expect(render()).rejects.toBe(notFoundError);
  await expect(render({}, 'not-an-id')).rejects.toBe(notFoundError);
  api.getImport.mockRejectedValue(new ApiError(403, 'no'));
  expect(await render()).toContain('The import did not load');
});

it('commits through the API for a valid id and lands on the result page, or back with the reason', async () => {
  api.commitImport.mockResolvedValue(base);
  const form = new FormData();
  form.set('id', ID.toUpperCase());
  await expect(commitImportAction(form)).rejects.toThrow(`REDIRECT:/imports/result/${ID}`);
  expect(api.commitImport).toHaveBeenCalledExactlyOnceWith({ accessToken: 't' }, ID);
  api.commitImport.mockRejectedValue(new ApiError(403, 'no'));
  await expect(commitImportAction(form)).rejects.toThrow(/REDIRECT:\/imports\/result\/.*\?error=/);
  const bad = new FormData();
  bad.set('id', 'x');
  api.commitImport.mockClear();
  await expect(commitImportAction(bad)).rejects.toThrow('REDIRECT:/imports');
  expect(api.commitImport).not.toHaveBeenCalled();
});

it('saves a per-row new or attach choice through the API and returns to the result page', async () => {
  api.resolveImportRow.mockResolvedValue(base);
  const fresh = new FormData();
  fresh.set('id', ID.toUpperCase());
  fresh.set('line', '2');
  fresh.set('choice', 'new');
  await expect(resolveImportRowAction(fresh)).rejects.toThrow(`REDIRECT:/imports/result/${ID}`);
  expect(api.resolveImportRow).toHaveBeenCalledExactlyOnceWith({ accessToken: 't' }, ID, {
    line: 2,
    resolution: 'new',
  });

  api.resolveImportRow.mockClear();
  const attach = new FormData();
  attach.set('id', ID);
  attach.set('line', '2');
  attach.set('choice', `attach:${MATCH}`);
  await expect(resolveImportRowAction(attach)).rejects.toThrow(`REDIRECT:/imports/result/${ID}`);
  expect(api.resolveImportRow).toHaveBeenCalledExactlyOnceWith({ accessToken: 't' }, ID, {
    line: 2,
    resolution: 'attach',
    targetPartyId: MATCH,
  });

  api.resolveImportRow.mockRejectedValue(
    new ApiError(409, 'conflict', {
      error: {
        code: 'conflict',
        message: 'This import is already committed.',
        correlationId: 'c1',
      },
    }),
  );
  await expect(resolveImportRowAction(attach)).rejects.toThrow(
    `REDIRECT:/imports/result/${ID}?error=This+import+is+already+committed.`,
  );
  api.resolveImportRow.mockClear();
  for (const [key, value] of [
    ['id', 'x'],
    ['line', '1'],
    ['choice', 'bogus'],
    ['choice', 'attach:not-a-guid'],
  ] as const) {
    const bad = new FormData();
    bad.set('id', ID);
    bad.set('line', '2');
    bad.set('choice', 'new');
    bad.set(key, value);
    await expect(resolveImportRowAction(bad)).rejects.toThrow(/REDIRECT:\/imports/);
  }
  expect(api.resolveImportRow).not.toHaveBeenCalled();
});

it('says an expired preview was cleared, offers no import and shows no rows (FU11)', async () => {
  api.getImport.mockResolvedValue({ ...base, status: 'expired', rows: [] });
  const html = await render();
  expect(html).toContain('Expired people.csv');
  expect(html).toContain('This preview expired.');
  expect(html).toContain('its rows were deleted');
  expect(html).not.toContain('Import 1 row');
  expect(html).not.toContain('Rows of the import');
  expect(html).not.toContain('error report');
  expect(html).toContain('Upload a different file');
});
