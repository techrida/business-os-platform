// Unit tests of the payroll setup pages, tabs, failure mapping and name/value lines (P7 F28; tests W1 to W6).
// Run with: pnpm --filter @bos/workspace exec vitest run 'src/app/(app)/payroll'
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PayrollComponentDto } from '@bos/contracts';

import { ApiError } from '@/lib/api';

import { SetupTabs } from './_components/setup-tabs';
import ComponentsPage from './components/page';
import { payrollFailure } from './_lib/failure';
import { parseNameValueLines } from './_lib/params';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  listPayrollComponents: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-payroll', () => ({
  listPayrollComponents: mocks.listPayrollComponents,
}));
vi.mock('next/navigation', () => ({
  redirect: mocks.redirect,
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useActionState: () => [{ status: 'idle' }, () => undefined, false],
  };
});
vi.mock('./components/actions', () => ({
  createComponentAction: vi.fn(),
  updateComponentAction: vi.fn(),
  addVersionAction: vi.fn(),
  testCalculationAction: vi.fn(),
}));
vi.mock('@/components/ui/hub-layout', () => ({
  HubLayout: ({
    title,
    actions,
    children,
  }: {
    title: string;
    actions?: ReactNode;
    children: ReactNode;
  }) => (
    <main>
      <h1>{title}</h1>
      {actions}
      {children}
    </main>
  ),
}));
vi.mock('@/components/ui/disclosure', () => ({
  Disclosure: ({ title, children }: { title: string; children: ReactNode }) => (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  ),
}));
vi.mock('@/components/ui/tab-nav', () => ({
  TabNav: ({
    label,
    items,
    activeHref,
  }: {
    label: string;
    items: readonly { href: string; label: string }[];
    activeHref: string;
  }) => (
    <nav aria-label={label}>
      {items.map((item) => (
        <a
          key={item.href}
          href={item.href}
          aria-current={item.href === activeHref ? 'page' : undefined}
        >
          {item.label}
        </a>
      ))}
    </nav>
  ),
}));
vi.mock('@/components/p2/quotations/action-dialog', () => ({
  ActionDialog: ({ triggerLabel }: { triggerLabel: string }) => <button>{triggerLabel}</button>,
  PendingLine: () => null,
  useFocusOnProblem: () => undefined,
}));

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const ID3 = '33333333-3333-4333-8333-333333333333';
const ID4 = '44444444-4444-4444-8444-444444444444';
const ID5 = '55555555-5555-4555-8555-555555555555';
const ID6 = '66666666-6666-4666-8666-666666666666';
const AT = '2026-01-01T00:00:00.000Z';
const session = { accessToken: 'staff-token', orgKind: 'staff', roles: ['accountant'] };

const hra: PayrollComponentDto = {
  id: ID1,
  code: 'HRA',
  name: 'House rent allowance',
  kind: 'earning',
  calc: 'formula',
  tags: [],
  sort: 20,
  status: 'active',
  retiredAt: null,
  version: 2,
  createdAt: AT,
  updatedAt: AT,
  versions: [
    {
      id: ID2,
      componentId: ID1,
      effectiveFrom: '2026-07-01',
      effectiveTo: null,
      formula: 'round(BASIC * pct / 100, 2)',
      params: { pct: '40' },
      isExample: true,
      signoffId: null,
      createdBy: ID6,
      createdAt: AT,
      updatedAt: AT,
    },
    {
      id: ID3,
      componentId: ID1,
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-07-01',
      formula: 'round(BASIC * pct / 100, 2)',
      params: { pct: '35' },
      isExample: true,
      signoffId: null,
      createdBy: ID6,
      createdAt: AT,
      updatedAt: AT,
    },
  ],
  linked: false,
};

const basic: PayrollComponentDto = {
  id: ID5,
  code: 'BASIC',
  name: 'Basic salary',
  kind: 'earning',
  calc: 'fixed',
  tags: [],
  sort: 10,
  status: 'active',
  retiredAt: null,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  versions: [
    {
      id: ID6,
      componentId: ID5,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      formula: null,
      params: {},
      isExample: false,
      signoffId: null,
      createdBy: ID4,
      createdAt: AT,
      updatedAt: AT,
    },
  ],
  linked: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.listPayrollComponents.mockResolvedValue([basic, hra]);
});

describe('payroll setup pages (F28)', () => {
  it('W1 shows the no-access note and redirects a salary-only holder', async () => {
    mocks.getPermissionCheck.mockResolvedValue(() => false);
    const html = renderToStaticMarkup(await ComponentsPage());
    expect(html).toContain('Your roles do not include payroll setup.');
    expect(mocks.listPayrollComponents).not.toHaveBeenCalled();

    mocks.getPermissionCheck.mockResolvedValue((p: string) => p === 'payroll.salary.read');
    await ComponentsPage();
    expect(mocks.redirect).toHaveBeenCalledWith('/payroll/structures');
    expect(mocks.listPayrollComponents).not.toHaveBeenCalled();
  });

  it('W3 shows write buttons only to a writer', async () => {
    mocks.getPermissionCheck.mockResolvedValue((p: string) => p === 'payroll.config.write');
    const writerHtml = renderToStaticMarkup(await ComponentsPage());
    for (const label of ['New component', 'Test calculation', 'New version', 'Edit']) {
      expect(writerHtml, label).toContain(label);
    }
    mocks.getPermissionCheck.mockResolvedValue((p: string) => p === 'payroll.run.read');
    const readerHtml = renderToStaticMarkup(await ComponentsPage());
    for (const label of ['New component', 'Test calculation', 'New version', 'Edit']) {
      expect(readerHtml, label).not.toContain(label);
    }
  });

  it('W4 SetupTabs shows the tabs the person may open', () => {
    const html = renderToStaticMarkup(
      <SetupTabs active="components" can={(p) => p === 'payroll.config.write'} />,
    );
    expect(html).toContain('href="/payroll/components"');
    expect(html).toContain('href="/payroll/tables"');
    expect(html).toContain('Components');
    expect(html).toContain('Tables');
    expect(html).toMatch(/aria-current="page"[^>]*>Components</);
    const salaryHtml = renderToStaticMarkup(
      <SetupTabs active="components" can={(p) => p === 'payroll.salary.read'} />,
    );
    expect(salaryHtml).toContain('href="/payroll/structures"');
    expect(salaryHtml).toContain('href="/payroll/employees"');
    expect(salaryHtml).toContain('Structures');
    expect(salaryHtml).toContain('Employees');
    expect(salaryHtml).not.toContain('href="/payroll/components"');
    expect(renderToStaticMarkup(<SetupTabs active="components" can={() => false} />)).toBe('');
  });

  it('W5 turns API errors into field messages', () => {
    const formula = payrollFailure(
      new ApiError(422, 'refused', {
        error: {
          code: 'payroll_formula_invalid',
          message: 'Unknown name pct. Add it as a parameter or use a payroll input',
          correlationId: 'corr-1',
          details: {
            position: '8',
            message: 'Unknown name pct. Add it as a parameter or use a payroll input',
            code: 'HRA',
          },
        },
      }),
    );
    expect(formula).toMatchObject({
      status: 'error',
      fields: {
        formula:
          'At character 9: Unknown name pct. Add it as a parameter or use a payroll input (HRA)',
      },
    });

    const taken = payrollFailure(
      new ApiError(409, 'refused', {
        error: {
          code: 'payroll_component_code_taken',
          message: 'Another payroll component already uses the code BASIC',
          correlationId: 'corr-1',
          details: { code: 'BASIC' },
        },
      }),
    );
    expect(taken).toMatchObject({
      status: 'error',
      fields: { code: 'Another component already uses this code.' },
    });

    const conflict = payrollFailure(
      new ApiError(409, 'refused', {
        error: { code: 'conflict', message: 'changed', correlationId: 'corr-1' },
      }),
    );
    expect(conflict).toMatchObject({
      status: 'error',
      message: 'Someone changed this component. Close this window and open it again.',
    });
  });

  it('W6 reads name = value lines', () => {
    expect(parseNameValueLines('pct = 40\n\nrate=2')).toEqual({
      ok: true,
      value: { pct: '40', rate: '2' },
    });
    expect(parseNameValueLines('pct 40')).toEqual({ ok: false, line: 1 });
    expect(parseNameValueLines('a = 1\na = 2')).toEqual({ ok: false, line: 2 });
  });
});
