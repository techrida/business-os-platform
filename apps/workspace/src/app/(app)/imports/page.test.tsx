import type { PartyImportBatch } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['founder'] as string[] }));
const guard = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => guard);
const api = vi.hoisted(() => ({ listImports: vi.fn() }));
vi.mock('@/lib/api-imports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-imports')>()),
  ...api,
}));
vi.mock('@/lib/grants', async () => {
  const { DEFAULT_ROLE_PERMISSIONS } = await import('@bos/contracts');
  return {
    getGrants: (s: { roles: string[] }) =>
      Promise.resolve(
        new Map(
          s.roles.flatMap((r) =>
            Object.entries(DEFAULT_ROLE_PERMISSIONS[r as keyof typeof DEFAULT_ROLE_PERMISSIONS]),
          ),
        ),
      ),
    hasGrant: (g: Map<string, string>, p: string) => g.has(p),
  };
});

const { default: ImportPage } = await import('./page');
const batch: PartyImportBatch = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'party',
  status: 'committed',
  fileName: 'people.csv',
  rowCount: 10,
  validCount: 0,
  createdCount: 7,
  duplicateCount: 1,
  errorCount: 2,
  createdByUserId: '22222222-2222-4222-8222-222222222222',
  createdAt: '2026-11-21T04:00:00.000Z',
  committedAt: '2026-11-21T04:05:00.000Z',
};
const render = async (searchParams: { error?: string } = {}) =>
  renderToStaticMarkup(await ImportPage({ searchParams: Promise.resolve(searchParams) }));

beforeEach(() => {
  vi.clearAllMocks();
  session.roles = ['founder'];
  guard.requireStaffSession.mockResolvedValue(session);
  api.listImports.mockResolvedValue([batch]);
});

it('shows the one master schema, both template links, the upload form and recent imports', async () => {
  const html = await render();
  expect(guard.requireStaffSession).toHaveBeenCalledWith('/imports');
  expect(html).toContain('/imports/template');
  expect(html).toContain('/imports/template?format=xlsx');
  expect(html).toContain('action="/imports/upload"');
  expect(html.toLowerCase()).toContain('enctype="multipart/form-data"');
  expect(html).toContain('type="file"');
  expect(html).toContain('.csv,.xlsx,.ods');
  expect(html).toContain('Required columns: legal_name, contact_name.');
  expect(html).toContain(
    'All columns: party_type, legal_name, website, pan_vat_no, industry, kind, vat_registered, address_line, address_city, country, default_currency, contact_name, contact_title, contact_emails, contact_phones, contact_phone_labels, contact_country, contact_is_primary, contact_email_labels.',
  );
  expect(html).toContain('party_type (customer, vendor or partner)');
  expect(html).toContain('only legal_name and contact_name are required');
  expect(html).toContain('kind is company, proprietor or foreign');
  expect(html).toContain('contact_email_labels gives one label per email');
  expect(html).toContain('Rows with the same legal_name add roles to the same organization');
  expect(html).toContain('Himalayan Traders Pvt. Ltd.');
  expect(html).toContain('customer | Himalayan Traders Pvt. Ltd.');
  expect(html).toContain('people.csv');
  expect(html).toContain(`/imports/result/${batch.id}`);
  expect(api.listImports).toHaveBeenCalledWith(session);
});

it('opens for a role with any import grant, and explains when it has none', async () => {
  session.roles = ['sales'];
  expect(await render()).toContain('action="/imports/upload"');
  expect(api.listImports).toHaveBeenCalledWith(session);
  session.roles = ['accountant'];
  const html = await render();
  expect(html).toContain('needs customer, vendor or partner write access');
});

it('shows why the last upload was refused, and a failed history load without hiding the form', async () => {
  api.listImports.mockRejectedValue(new ApiError(502, 'down'));
  const html = await render({ error: 'The column "x" is missing' });
  expect(html).toContain('The file was not accepted');
  expect(html).toContain('The column &quot;x&quot; is missing');
  expect(html).toContain('type="file"');
});
