import type { MyEmployeeDto, MyWorkTileDto, WorkSummaryDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { textOf } from '@/test/api-fetch-stub';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  getWorkSummary: vi.fn(),
  getMyEmployee: vi.fn(),
  getMeOrNull: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ id: 'session', accessToken: 'test', roles: [] }),
}));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve(() => true),
  getMeOrNull: mocks.getMeOrNull,
}));
vi.mock('@/lib/api-people-me', () => ({ getWorkSummary: mocks.getWorkSummary }));
vi.mock('@/lib/api-employees', () => ({ getMyEmployee: mocks.getMyEmployee }));
vi.mock('./profile/actions', () => ({
  savePersonalDetailsAction: vi.fn(),
  revealMyIdentifierAction: vi.fn(),
  revealMyBankAccountAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/me/profile',
  useSearchParams: () => new URLSearchParams(),
}));

const { default: MyWorkPage } = await import('./page');
const { default: MyRecordPage } = await import('./profile/page');

const E1 = '11111111-1111-4111-8111-111111111111';
const R1 = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = '33333333-3333-4333-8333-333333333333';

const tasks: MyWorkTileDto = {
  key: 'tasks',
  title: 'My tasks',
  headline: 'Nothing open',
  lines: [],
  links: [{ label: 'Open projects', href: '/projects' }],
};

const render = async (page: () => Promise<React.JSX.Element>) => renderToStaticMarkup(await page());

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getMeOrNull.mockResolvedValue({ id: 'user-1', avatarDocumentId: null });
});

describe('My work', () => {
  it('My work shows tiles and, for a person without a record, the notice', async () => {
    const summary: WorkSummaryDto = { employeeId: null, tiles: [tasks], team: null };
    mocks.getWorkSummary.mockResolvedValue(summary);
    const html = await render(MyWorkPage);
    const text = textOf(html);
    expect(html).toMatch(/<h1[^>]*>My work<\/h1>/);
    expect(text).toContain('No employee record yet');
    expect(text).toContain(
      'HR has not created your employee record. Your tasks and timesheets still work.',
    );
    expect(text).toContain('My tasks');
    expect(text).not.toContain('My team');
    expect(text).not.toContain('Nothing here yet');
  });

  it('My work shows My team for a manager', async () => {
    mocks.getWorkSummary.mockResolvedValue({
      employeeId: E1,
      tiles: [tasks],
      team: {
        awayToday: [
          {
            employee: { id: R1, employeeNo: 'D-001', displayName: 'Anita Break', userId: null },
            label: 'On leave',
          },
        ],
        approvalsWaiting: 3,
      },
    } satisfies WorkSummaryDto);
    const text = textOf(await render(MyWorkPage));
    expect(text).toContain('My team');
    expect(text).toContain('Away today');
    expect(text).toContain('Anita Break · On leave');
    expect(text).toContain('Waiting for your decision');
    expect(text).not.toContain('No employee record yet');
  });

  it('says it could not load the page when the read fails, without fake tiles', async () => {
    mocks.getWorkSummary.mockRejectedValue(new Error('down'));
    const text = textOf(await render(MyWorkPage));
    expect(text).toContain('Could not load your work. Reload the page.');
    expect(text).not.toContain('My tasks');
    expect(text).not.toContain('Nothing here yet');
  });

  it('says there is nothing yet when a person with a record has no tile', async () => {
    mocks.getWorkSummary.mockResolvedValue({ employeeId: E1, tiles: [], team: null });
    expect(textOf(await render(MyWorkPage))).toContain('Nothing here yet');
  });
});

describe('My record', () => {
  const mine: MyEmployeeDto = {
    employee: {
      id: E1,
      displayName: 'Anita Break',
      legalName: 'Anita Break',
      preferredName: null,
      positionTitle: 'Designer',
      departmentId: null,
      departmentName: 'Design',
      manager: null,
      employeeNo: 'D-001',
      employmentType: 'permanent',
      status: 'active',
      joinDate: '2025-07-17',
      version: 3,
      gender: 'female',
      dateOfBirth: null,
      personalEmail: 'anita@example.com',
      personalPhone: null,
      currentAddress: {
        line1: 'Ward 4',
        line2: null,
        municipality: 'Lalitpur',
        district: null,
        province: 'Bagmati',
        country: 'NP',
      },
      permanentAddress: null,
      emergencyContact: { name: 'Ram Break', relationship: 'Brother', phone: '9811111111' },
      personalPurgedAt: null,
      identifiers: [
        { kind: 'pan', last4: '1234', purged: false, updatedAt: '2026-12-01T00:00:00.000Z' },
      ],
    },
    bankAccounts: [
      {
        id: ACCOUNT,
        bankName: 'Nabil Bank',
        branch: null,
        accountName: 'Anita Break',
        last4: '4321',
        isPrimary: true,
        status: 'active',
        purged: false,
        version: 1,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    lineManager: {
      userId: null,
      source: 'manager',
      manager: { id: R1, employeeNo: 'D-003', displayName: 'Manny Jer', userId: null },
      on: '2026-12-06',
    },
    directReportCount: 0,
  };

  it('My record shows the five panels and masks numbers', async () => {
    mocks.getMyEmployee.mockResolvedValue(mine);
    const html = await render(MyRecordPage);
    const text = textOf(html);
    expect(html).toMatch(/<h1[^>]*>My record<\/h1>/);
    for (const heading of [
      'Employment',
      'Personal details',
      'Emergency contact',
      'Identity numbers',
      'Bank accounts',
    ]) {
      const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(html).toMatch(new RegExp(`<h2[^>]*>${escaped}</h2>`));
    }
    expect(text).toContain('Manny Jer');
    expect(text).toContain('Permanent');
    expect(text).toContain('Ward 4, Lalitpur, Bagmati, NP');
    expect(text).toContain('Ram Break');
    expect(text).toContain('Nabil Bank (primary)');
    expect(text).toContain('•••• 1234');
    expect(text).toContain('•••• 4321');
    expect(text).not.toContain('No employee record yet');
    expect(html).toMatch(/<button[^>]*>Edit personal details<\/button>/);
    expect(text).toContain('Name, picture and sign-in');
  });

  it('My record shows the notice for a person without a record', async () => {
    mocks.getMyEmployee.mockResolvedValue({ ...mine, employee: null, bankAccounts: [] });
    const text = textOf(await render(MyRecordPage));
    expect(text).toContain('No employee record yet');
    expect(text).not.toContain('Employment');
  });

  it('My record hides removed personal details and numbers', async () => {
    mocks.getMyEmployee.mockResolvedValue({
      ...mine,
      employee: {
        ...mine.employee!,
        personalPurgedAt: '2026-12-01T00:00:00.000Z',
        identifiers: [
          { kind: 'pan', last4: null, purged: true, updatedAt: '2026-12-01T00:00:00.000Z' },
        ],
      },
      bankAccounts: [],
    });
    const html = await render(MyRecordPage);
    const text = textOf(html);
    expect(text).toContain('Removed after the retention period.');
    expect(text).not.toContain('Edit personal details');
    expect(text).toContain('Removed');
    expect(text).not.toContain('•••• 1234');
    expect(text).toContain('None recorded.');
  });
});
