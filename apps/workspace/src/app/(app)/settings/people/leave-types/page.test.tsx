import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/people/leave-types',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const mocks = vi.hoisted(() => ({
  listLeaveTypes: vi.fn(),
  listLeaveYears: vi.fn(),
  getLeaveType: vi.fn(),
  getSetting: vi.fn(),
}));
vi.mock('@/lib/api-leave', () => ({
  listLeaveTypes: mocks.listLeaveTypes,
  listLeaveYears: mocks.listLeaveYears,
  getLeaveType: mocks.getLeaveType,
}));
vi.mock('@/lib/api-admin', () => ({ getSetting: mocks.getSetting, putSetting: vi.fn() }));

const { default: LeaveTypesPage } = await import('./page');
const { default: LeaveTypePage } = await import('./[id]/page');

const AT = '2026-12-01T00:00:00.000Z';
const SHIPPED: readonly [string, string, boolean, boolean][] = [
  ['annual', 'Annual leave', true, false],
  ['sick', 'Sick leave', true, true],
  ['casual', 'Casual leave', true, false],
  ['maternity', 'Maternity leave', true, true],
  ['paternity', 'Paternity leave', true, false],
  ['bereavement', 'Bereavement leave', true, false],
  ['unpaid', 'Unpaid leave', false, false],
  ['compensatory', 'Compensatory leave', true, false],
  ['other', 'Other leave', false, false],
];
const typeOf = (key: string, name: string, paid: boolean, sensitive: boolean, n: number) => ({
  id: `00000000-0000-4000-8000-0000000000${String(10 + n)}`,
  key,
  name,
  paid,
  sensitive,
  status: 'draft' as const,
  confirmedAt: key === 'sick' ? null : AT,
  confirmedBy: null,
  createdBy: null,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  confirmed: key !== 'sick',
  policies: [],
  policyInForce: null,
});
const rule = (typeId: string) => ({
  id: '00000000-0000-4000-8000-0000000000f1',
  leaveTypeId: typeId,
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  accrualMethod: 'monthly' as const,
  accrualDays: '1.50',
  maxBalanceDays: null,
  carryForwardCapDays: '5.00',
  carryForwardExpiryMonths: 3,
  eligibility: {},
  evidenceAfterDays: null,
  maxConsecutiveDays: null,
  allowHalfDay: true,
  allowNegative: false,
  negativeLimitDays: null,
  countNonWorkingDays: false,
  payrollImpact: 'none' as const,
  confirmedAt: null,
  confirmedBy: null,
  createdBy: '00000000-0000-4000-8000-0000000000d1',
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  confirmed: false,
});

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rowOf = (html: string, text: string) =>
  html.match(new RegExp(`<tr[^>]*>(?:(?!</tr>).)*${escape(text)}(?:(?!</tr>).)*</tr>`, 's'))?.[0] ??
  '';

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
  mocks.listLeaveTypes.mockResolvedValue(SHIPPED.map(([k, n, p, s], i) => typeOf(k, n, p, s, i)));
  mocks.listLeaveYears.mockResolvedValue([]);
  mocks.getSetting.mockResolvedValue({
    key: 'people.leave.year_basis',
    value: 'fiscal_year',
    version: null,
  });
});

describe('Settings > People > Leave types', () => {
  it('shipped types and the year basis show their markers', async () => {
    const html = renderToStaticMarkup((await LeaveTypesPage()) as ReactElement);
    const text = visible(html);
    expect(guard.requireSection).toHaveBeenCalledWith('people.leave-types');
    for (const [, name] of SHIPPED) expect(text).toContain(name);
    expect(visible(rowOf(html, 'Sick leave'))).toContain('Default, please confirm');
    expect(visible(rowOf(html, 'Annual leave'))).not.toContain('Default, please confirm');
    const basis = html.slice(html.indexOf('Leave year basis'));
    expect(visible(basis)).toContain('Default, please confirm');
    expect(text).toContain('No leave year yet');
  });

  it('a type page shows rules with Not confirmed and the right buttons', async () => {
    const draft = typeOf('annual', 'Annual leave', true, false, 0);
    mocks.getLeaveType.mockResolvedValue({
      ...draft,
      policies: [rule(draft.id)],
      policyInForce: rule(draft.id),
    });
    const html = renderToStaticMarkup(
      (await LeaveTypePage({ params: Promise.resolve({ id: draft.id }) })) as ReactElement,
    );
    const text = visible(html);
    expect(mocks.getLeaveType).toHaveBeenCalledWith(session, draft.id);
    expect(html).toMatch(/<h1[^>]*>Annual leave<\/h1>/);
    const rules = rowOf(html, '2026-01-01');
    expect(visible(rules)).toContain('Not confirmed');
    expect(visible(rules)).toContain('Confirm');
    expect(text).toContain('Activate');
    expect(text).not.toContain('Retire');
  });
});
