import type { AttendanceCorrectionDto } from '@bos/contracts';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const nav = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/navigation', () => nav);
vi.mock('@/app/(app)/attendance/corrections/actions', () => ({
  saveCorrectionDraftAction: vi.fn(),
  submitCorrectionAction: vi.fn(),
  cancelCorrectionAction: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/people/people-hub-layout', () => ({
  PeopleHubLayout: ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => (
    <main>
      {actions}
      {children}
    </main>
  ),
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({
    options = [],
    name,
    defaultValue,
  }: {
    options?: readonly { value: string; label: string }[];
    name?: string;
    defaultValue?: string;
  }) => (
    <select name={name} defaultValue={defaultValue}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock('@/components/people/attendance/correction-form', () => ({
  CorrectionForm: ({ title }: { title: string }) => <div>Correction form: {title}</div>,
}));
vi.mock('@/components/ui/record-approval-panel', () => ({
  RecordApprovalPanel: ({ reloadHref }: { reloadHref: string }) => (
    <aside>Approval panel: {reloadHref}</aside>
  ),
}));

const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const grants = vi.hoisted(() => ({ hasGrant: vi.fn(), grantScope: vi.fn() }));
vi.mock('@/lib/grants', () => grants);
const viewer = vi.hoisted(() => ({ loadPeopleViewer: vi.fn() }));
vi.mock('@/lib/people-viewer.server', () => viewer);
const api = vi.hoisted(() => ({
  listAttendanceCorrections: vi.fn(),
  getAttendanceCorrection: vi.fn(),
}));
vi.mock('@/lib/api-attendance-periods', () => api);
const employeesApi = vi.hoisted(() => ({ listEmployees: vi.fn() }));
vi.mock('@/lib/api-employees', () => employeesApi);
const approval = vi.hoisted(() => ({ loadRecordApproval: vi.fn() }));
vi.mock('@/lib/record-approval.server', () => approval);

const { default: AttendanceCorrectionsPage } = await import('./page');
const { default: AttendanceCorrectionPage } = await import('./[id]/page');

const ID = '00000000-0000-4000-8000-0000000000c1';
const E1 = '00000000-0000-4000-8000-0000000000e1';
const U1 = '00000000-0000-4000-8000-0000000000a1';
const DOC = '00000000-0000-4000-8000-0000000000d1';
const AT = '2026-11-02T04:00:00.000Z';
const session = { accessToken: 't', orgKind: 'staff', roles: ['employee'] } as Session;

const correction = (over: Partial<AttendanceCorrectionDto> = {}): AttendanceCorrectionDto => ({
  id: ID,
  number: 'ATC-2083/84-00001',
  employeeId: E1,
  workDate: '2026-11-02',
  kind: 'missed_punch',
  requestedIn: '2026-11-02T03:30:00.000Z',
  requestedOut: null,
  reason: 'Forgot to punch in',
  status: 'submitted',
  approvalRequestId: null,
  lockedPeriod: false,
  appliedAt: null,
  filedBy: U1,
  submittedAt: AT,
  decidedAt: null,
  version: 2,
  createdAt: AT,
  updatedAt: AT,
  employee: { id: E1, employeeNo: 'EMP-0001', displayName: 'Anita Break', userId: U1 },
  evidenceDocumentIds: [],
  ...over,
});

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

const setViewer = (grantsMap: [string, string][], directReportCount = 0) => {
  const map = new Map(grantsMap);
  viewer.loadPeopleViewer.mockResolvedValue({
    grants: map,
    employeeId: E1,
    directReportCount,
  });
  grants.hasGrant.mockImplementation((g: ReadonlyMap<string, string>, permission: string) =>
    g.has(permission),
  );
  grants.grantScope.mockImplementation((g: ReadonlyMap<string, string>, permission: string) =>
    g.get(permission),
  );
};

const renderList = async (view?: string) =>
  renderToStaticMarkup(
    (await AttendanceCorrectionsPage({
      searchParams: Promise.resolve(view === undefined ? {} : { view }),
    })) as ReactElement,
  );

const renderRecord = async () =>
  renderToStaticMarkup(
    (await AttendanceCorrectionPage({ params: Promise.resolve({ id: ID }) })) as ReactElement,
  );

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  api.listAttendanceCorrections.mockResolvedValue({ items: [], total: 0 });
  api.getAttendanceCorrection.mockResolvedValue(correction());
  approval.loadRecordApproval.mockResolvedValue({ approval: null, canDecide: false });
  employeesApi.listEmployees.mockResolvedValue({ items: [], total: 0 });
});

describe('attendance corrections pages', () => {
  it('PG1 the corrections tab shows the views the viewer has', async () => {
    setViewer([
      ['attendance.read', 'own'],
      ['attendance.correct', 'own'],
    ]);
    let html = await renderList('all');
    let body = text(html);
    expect(api.listAttendanceCorrections).toHaveBeenCalledWith(session, {
      view: 'mine',
      limit: 100,
    });
    expect(html).not.toContain('name="view"');
    expect(body).toContain('Request correction');

    setViewer(
      [
        ['attendance.read', 'own'],
        ['attendance.correct', 'own'],
      ],
      2,
    );
    html = await renderList();
    body = text(html);
    expect(html).toContain('name="view"');
    expect(body).toContain('My corrections');
    expect(body).toContain('My team');
    expect(body).not.toContain('Everyone');
    expect(body).toContain('Request correction');

    setViewer([
      ['attendance.read', 'all'],
      ['attendance.correct', 'own'],
    ]);
    api.listAttendanceCorrections.mockClear();
    html = await renderList('all');
    body = text(html);
    expect(body).toContain('Everyone');
    expect(body).toContain('Request correction');
    expect(api.listAttendanceCorrections).toHaveBeenCalledWith(session, {
      view: 'all',
      limit: 100,
    });
  });

  it('PG2 the record page shows facts, files and the approval panel', async () => {
    setViewer([
      ['attendance.read', 'own'],
      ['attendance.correct', 'own'],
    ]);
    api.getAttendanceCorrection.mockResolvedValue(
      correction({
        lockedPeriod: true,
        evidenceDocumentIds: [DOC],
        approvalRequestId: '00000000-0000-4000-8000-0000000000a9',
      }),
    );
    approval.loadRecordApproval.mockResolvedValue({ approval: null, canDecide: false });
    let html = await renderRecord();
    let body = text(html);
    expect(body).toContain('Waiting for manager');
    expect(body).toContain('Locked period');
    expect(body).toContain('File 1');
    expect(html).toContain(`href="/api/attendance/corrections/${ID}/evidence?documentId=${DOC}"`);
    expect(body).toContain('Cancel');
    expect(body).toContain(`Approval panel: /attendance/corrections/${ID}`);
    expect(approval.loadRecordApproval).toHaveBeenCalledWith(
      session,
      '00000000-0000-4000-8000-0000000000a9',
    );

    api.getAttendanceCorrection.mockResolvedValue(correction({ status: 'draft' }));
    html = await renderRecord();
    body = text(html);
    expect(body).toContain('Correction form: Correction ATC-2083/84-00001');
    expect(body).not.toContain('Approval panel');

    api.getAttendanceCorrection.mockRejectedValue(new ApiError(404, 'Not found'));
    await expect(renderRecord()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(nav.notFound).toHaveBeenCalled();
  });
});
