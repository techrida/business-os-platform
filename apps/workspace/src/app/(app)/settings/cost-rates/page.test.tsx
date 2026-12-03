// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

const mocks = vi.hoisted(() => ({
  getMe: vi.fn(),
  getSession: vi.fn(),
  getWorkdaySettings: vi.fn(),
  getMemoDirectory: vi.fn(),
  apiFetch: vi.fn(),
  listCostRates: vi.fn(),
  createCostRate: vi.fn(),
  endCostRate: vi.fn(),
  updateWorkdaySettings: vi.fn(),
  call: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({ getSession: mocks.getSession }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  getMe: mocks.getMe,
  apiFetch: mocks.apiFetch,
}));
vi.mock('@/lib/api-timesheets', async (original) => ({
  ...(await original<typeof import('@/lib/api-timesheets')>()),
  getWorkdaySettings: mocks.getWorkdaySettings,
  listCostRates: mocks.listCostRates,
  createCostRate: mocks.createCostRate,
  endCostRate: mocks.endCostRate,
  updateWorkdaySettings: mocks.updateWorkdaySettings,
}));
vi.mock('@/lib/api-kernel', () => ({ getMemoDirectory: mocks.getMemoDirectory }));
vi.mock('@/lib/api-procurement', () => ({ call: mocks.call }));

const { default: Page } = await import('./page');
const { addRateAction, saveWorkdayAction } = await import('./actions');

const personId = 'c54eb755-7184-4a7e-9331-865a54d024c1';
const query = () => ({ searchParams: Promise.resolve({ user: personId }) });
const grants = (...permissions: string[]) =>
  mocks.getMe.mockResolvedValue({
    permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue({ accessToken: 'token', orgKind: 'staff', roles: ['sales'] });
  mocks.getWorkdaySettings.mockResolvedValue({ workdayHours: '7.5', version: 1 });
  mocks.getMemoDirectory.mockRejectedValue(new ApiError(403, 'No memo grant'));
  mocks.apiFetch.mockImplementation((_session: unknown, path: string) =>
    path === '/v1/timesheets/cost-rates/people'
      ? Promise.resolve(
          Response.json([{ userId: personId, displayName: 'Asha', role: 'Engineer · Delivery' }]),
        )
      : Promise.reject(new Error(`Unexpected request: ${path}`)),
  );
  mocks.listCostRates.mockResolvedValue([]);
  mocks.call.mockResolvedValue({ enabledCurrencies: ['NPR'] });
});

it('refuses staff without a cost rate grant before reading the page data', async () => {
  grants('timesheet.read');
  await expect(Page(query())).rejects.toThrow('REDIRECT:/settings/denied');
  expect(mocks.getWorkdaySettings).not.toHaveBeenCalled();
  expect(mocks.apiFetch).not.toHaveBeenCalled();
});

it('opens the selected person’s rates using live read grants, not the session role', async () => {
  grants('cost_rate.read');
  const html = renderToStaticMarkup(await Page(query()));
  expect(html).toContain('No rates yet');
  expect(html).toContain('Asha');
  expect(html).toContain('Engineer · Delivery');
  expect(mocks.apiFetch).toHaveBeenCalledWith(
    expect.anything(),
    '/v1/timesheets/cost-rates/people',
    undefined,
  );
  expect(mocks.getMemoDirectory).not.toHaveBeenCalled();
  expect(html).toContain('a half day is 3.75 h');
  expect(html).not.toContain('Add rate');
  expect(html).not.toContain('Save workday');
  expect(mocks.listCostRates).toHaveBeenCalledWith(expect.anything(), personId);
});

it('PROD-U31: opens a hidden person’s existing rate card from a direct link', async () => {
  grants('cost_rate.read');
  mocks.apiFetch.mockImplementation((_session: unknown, path: string) =>
    path === '/v1/timesheets/cost-rates/people'
      ? Promise.resolve(
          Response.json([
            { userId: personId, displayName: 'Setup Admin', role: null, hidden: true },
          ]),
        )
      : Promise.reject(new Error(`Unexpected request: ${path}`)),
  );
  const html = renderToStaticMarkup(await Page(query()));
  expect(html).toContain('Setup Admin');
  expect(html).toContain('No rates yet');
  expect(mocks.listCostRates).toHaveBeenCalledWith(expect.anything(), personId);
});

it('renders access errors inline, not as an error page', async () => {
  grants('cost_rate.read');
  mocks.listCostRates.mockRejectedValue(new ApiError(403, 'Denied'));
  expect(renderToStaticMarkup(await Page(query()))).toContain(
    'You do not have access to cost rates.',
  );
  expect(mocks.listCostRates).toHaveBeenCalledWith(expect.anything(), personId);
});

it('rechecks write permission in a separate action even when the page opens', async () => {
  grants('cost_rate.read');
  const result = await addRateAction({
    userId: personId,
    effectiveFrom: '2026-12-01',
    currency: 'NPR',
    hourlyRate: '50',
  });
  expect(result.status).toBe('error');
  expect(result.message).toContain('do not have permission');
  expect(mocks.createCostRate).not.toHaveBeenCalled();
});

it('saves the workday with the fetched version and a fresh idempotency key, asks to reload on conflict', async () => {
  grants('cost_rate.write');
  mocks.updateWorkdaySettings.mockRejectedValue(new ApiError(409, 'stale'));
  const result = await saveWorkdayAction({ workdayHours: '7.5', expectedVersion: 1 });
  expect(result.message).toContain('Reload the page');
  expect(mocks.updateWorkdaySettings).toHaveBeenCalledWith(
    expect.anything(),
    { workdayHours: '7.5', expectedVersion: 1 },
    expect.stringMatching(/^[a-f0-9-]{36}$/),
  );
});

it('reports missing directory permission without silently showing an empty people picker', async () => {
  grants('cost_rate.read');
  mocks.apiFetch.mockResolvedValue(Response.json({ error: 'Denied' }, { status: 403 }));
  const html = renderToStaticMarkup(await Page(query()));
  expect(html).toContain('You do not have access to cost rates.');
  expect(html).not.toContain('Choose a person to view their rates.');
  expect(mocks.apiFetch).toHaveBeenCalledWith(
    expect.anything(),
    '/v1/timesheets/cost-rates/people',
    undefined,
  );
  expect(mocks.listCostRates).not.toHaveBeenCalled();
});

it('validates an hourly cost on the server and preserves the API overlap message', async () => {
  grants('cost_rate.write');
  const data = { userId: personId, effectiveFrom: '2026-12-01', currency: 'NPR', hourlyRate: '0' };
  expect((await addRateAction(data)).status).toBe('error');
  expect(mocks.createCostRate).not.toHaveBeenCalled();
  mocks.createCostRate.mockRejectedValue(
    new ApiError(409, 'overlap', {
      error: {
        code: 'conflict',
        message: 'A rate already starts that day.',
        correlationId: 'test',
      },
    }),
  );
  expect(await addRateAction({ ...data, hourlyRate: '1.25' })).toMatchObject({
    status: 'error',
    message: 'A rate already starts that day.',
  });
});
