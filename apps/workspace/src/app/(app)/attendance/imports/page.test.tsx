import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  listAttendanceImports: vi.fn(),
  listAttendanceDevices: vi.fn(),
  loadPeopleViewer: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ accessToken: 't', orgKind: 'staff' }),
}));
vi.mock('@/lib/people-viewer.server', () => ({ loadPeopleViewer: mocks.loadPeopleViewer }));
vi.mock('@/lib/grants', () => ({
  hasGrant: (grants: ReadonlyMap<string, string>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/api-attendance-imports', () => ({
  listAttendanceImports: mocks.listAttendanceImports,
  listAttendanceDevices: mocks.listAttendanceDevices,
}));

const { default: AttendanceImportsPage } = await import('./page');

const BATCH_ID = '11111111-1111-4111-8111-111111111111';
const batch = {
  id: BATCH_ID,
  deviceId: '22222222-2222-4222-8222-222222222222',
  source: 'file',
  fileName: 'attlog.dat',
  fileSha256: null,
  format: 'zk_attlog',
  status: 'committed',
  rowsTotal: 4,
  rowsNew: 2,
  rowsDuplicate: 1,
  rowsInvalid: 1,
  rowsDigest: null,
  punchMin: '2026-12-01T03:15:00.000Z',
  punchMax: '2026-12-01T12:15:00.000Z',
  importedBy: '33333333-3333-4333-8333-333333333333',
  committedAt: '2026-12-02T03:15:00.000Z',
  version: 2,
  createdAt: '2026-12-02T03:14:00.000Z',
  updatedAt: '2026-12-02T03:15:00.000Z',
  deviceName: 'Front door',
  importedByName: 'Anita Break',
};
const device = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Front door',
  serialNo: 'SN-1',
  model: null,
  location: null,
  transport: 'file_import',
  status: 'active',
  lastImportAt: null,
  lastSeenAt: null,
  createdBy: '33333333-3333-4333-8333-333333333333',
  version: 1,
  createdAt: '2026-12-01T03:00:00.000Z',
  updatedAt: '2026-12-01T03:00:00.000Z',
};

const viewer = (grants: string[]) => ({
  grants: new Map(grants.map((grant) => [grant, 'all'])),
  employeeId: null,
  directReportCount: 0,
});
const render = async () =>
  renderToStaticMarkup(await AttendanceImportsPage({ searchParams: Promise.resolve({}) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.notFound.mockReset().mockImplementation(() => {
    throw new Error('NEXT_NOT_FOUND');
  });
  mocks.loadPeopleViewer.mockResolvedValue(viewer(['attendance.raw.read']));
  mocks.listAttendanceImports.mockResolvedValue([batch]);
  mocks.listAttendanceDevices.mockResolvedValue([device]);
});

it('lists the batches and hides the upload panel without attendance.import', async () => {
  const html = await render();
  expect(html).toContain('>Attendance</h1>');
  // The surrounding panel renders first, so the absent upload panel is a real absence.
  expect(html).toContain('>Imports</h2>');
  expect(html).toContain(`href="/attendance/imports/${BATCH_ID}"`);
  expect(html).toContain('attlog.dat');
  expect(html).toContain('>Committed</span>');
  expect(html).not.toContain('>Upload file</h2>');
});

it('offers the upload panel to a viewer who may import', async () => {
  mocks.loadPeopleViewer.mockResolvedValue(viewer(['attendance.raw.read', 'attendance.import']));
  const html = await render();
  expect(html).toContain('>Upload file</h2>');
  expect(html).toContain('action="/attendance/imports/upload"');
  expect(html).toContain('SN-1');
});

it('sends a viewer without attendance.raw.read to the not-found boundary', async () => {
  mocks.loadPeopleViewer.mockResolvedValue(viewer(['attendance.import']));
  await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
  expect(mocks.notFound).toHaveBeenCalledOnce();
  expect(mocks.listAttendanceImports).not.toHaveBeenCalled();
});
