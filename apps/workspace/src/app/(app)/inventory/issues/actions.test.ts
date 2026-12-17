import { ApiError } from '@/lib/api';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn(() => Promise.resolve({ roles: ['warehouse'] })),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error('REDIRECT ' + path);
  },
}));

const api = vi.hoisted(() => ({
  createStockIssue: vi.fn(),
  discardStockIssue: vi.fn(),
  getStockIssue: vi.fn(),
  postStockIssue: vi.fn(),
  reverseStockIssue: vi.fn(),
}));
vi.mock('@/lib/api-stock-issues', () => api);
const refs = vi.hoisted(() => ({ listStockBatches: vi.fn(), serialIdsFor: vi.fn() }));
vi.mock('@/lib/api-serials', () => ({ listStockBatches: refs.listStockBatches }));
vi.mock('@/lib/inventory-serials.server', () => ({ serialIdsFor: refs.serialIdsFor }));

const {
  createStockIssueAction,
  postStockIssueAction,
  discardStockIssueAction,
  reverseStockIssueAction,
} = await import('./actions');

const ID = '11111111-1111-4111-8111-111111111111';
const DEPARTMENT = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const LOCATION = '44444444-4444-4444-8444-444444444444';
const ITEM = '55555555-5555-4555-8555-555555555555';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const view = {
  id: ID,
  number: null,
  purpose: 'internal_use',
  projectId: null,
  projectName: null,
  departmentName: 'Ops',
  warehouseCode: 'MAIN',
  status: 'draft',
  occurredOn: null,
  isReversal: false,
  costCenterId: null,
  departmentId: DEPARTMENT,
  warehouseId: WAREHOUSE,
  reversesIssueId: null,
  reversesIssueNumber: null,
  reason: null,
  postedAt: null,
  version: 1,
  can: { edit: true, post: true, discard: true, reverse: false },
  lines: [
    {
      id: LOCATION,
      lineNo: 1,
      itemId: ITEM,
      itemCode: 'CAB',
      itemName: 'Cable',
      tracking: 'none',
      unitCode: 'pcs',
      locationId: LOCATION,
      locationCode: 'MAIN',
      batchId: null,
      batchNo: null,
      quantity: '2.0000',
      reversedQuantity: '0.0000',
      serials: [],
    },
  ],
};

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function createForm(intent: string, overrides: Record<string, string> = {}) {
  return form({
    idempotencyKey: KEY,
    intent,
    purpose: 'internal_use',
    departmentId: DEPARTMENT,
    warehouseId: WAREHOUSE,
    occurredOn: '2026-12-15',
    rowKeys: 'line-1',
    'item.line-1': ITEM,
    'location.line-1': LOCATION,
    'qty.line-1': '2',
    ...overrides,
  });
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  refs.listStockBatches.mockReset().mockResolvedValue({ items: [], total: 0 });
  refs.serialIdsFor.mockReset().mockResolvedValue({ ids: [], missing: [] });
  api.createStockIssue.mockResolvedValue(view);
  api.getStockIssue.mockResolvedValue(view);
  api.postStockIssue.mockResolvedValue({ ...view, number: 'ISS-1', status: 'posted' });
  api.discardStockIssue.mockResolvedValue({ ...view, status: 'discarded' });
  api.reverseStockIssue.mockResolvedValue({ ...view, id: ITEM, number: 'ISS-2', isReversal: true });
});

describe('W3 stock issue actions validate, post and undo', () => {
  it('requires a line and a project before calling the API', async () => {
    const empty = await createStockIssueAction(
      { key: KEY },
      form({ idempotencyKey: KEY, intent: 'draft', purpose: 'internal_use', rowKeys: 'line-1' }),
    );
    expect(empty.errors?.form).toBe('Add at least one line.');
    expect(api.createStockIssue).not.toHaveBeenCalled();

    const project = await createStockIssueAction(
      { key: KEY },
      createForm('draft', { purpose: 'project', projectId: '' }),
    );
    expect(project.errors?.projectId).toBe('Choose the project.');
    expect(api.createStockIssue).not.toHaveBeenCalled();
  });

  it('maps a typed batch number and redirects after saving a draft', async () => {
    refs.listStockBatches.mockResolvedValue({
      items: [{ id: LOCATION, batchNo: 'B-01' }],
      total: 1,
    });
    await expect(
      createStockIssueAction({ key: KEY }, createForm('draft', { 'batchNo.line-1': 'b-01' })),
    ).rejects.toThrow(`REDIRECT /inventory/issues/${ID}`);
    expect(api.createStockIssue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        lines: [{ itemId: ITEM, locationId: LOCATION, batchId: LOCATION, quantity: '2' }],
      }),
      KEY,
    );
    expect(api.postStockIssue).not.toHaveBeenCalled();
  });

  it('saves then posts, retaining the draft message when posting fails', async () => {
    api.postStockIssue.mockRejectedValue(
      new ApiError(409, 'x', {
        error: {
          code: 'stock_insufficient',
          message: 'Only 1 pcs remain.',
          correlationId: 'corr-12345678',
        },
      }),
    );
    const result = await createStockIssueAction({ key: KEY }, createForm('post'));
    expect(api.createStockIssue).toHaveBeenCalledOnce();
    expect(api.postStockIssue).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { occurredOn: '2026-12-15', expectedVersion: 1 },
      expect.any(String),
    );
    expect(result.error).toBe('Only 1 pcs remain. The issue was saved as a draft.');
  });

  it('posts and discards with their current version and idempotency key', async () => {
    expect(await postStockIssueAction(ID, 4, '2026-12-15', KEY)).toMatchObject({
      done: 'Posted. Issue ISS-1.',
    });
    expect(api.postStockIssue).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { occurredOn: '2026-12-15', expectedVersion: 4 },
      KEY,
    );
    expect(await discardStockIssueAction(ID, 5, KEY)).toMatchObject({ done: 'Draft discarded.' });
    expect(api.discardStockIssue).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { expectedVersion: 5 },
      KEY,
    );
  });

  it('requires an undo reason and reverses every stored line', async () => {
    expect(await reverseStockIssueAction(ID, ' ', '2026-12-15', KEY)).toMatchObject({
      errors: { reason: 'Say why the issue is undone.' },
    });
    const result = await reverseStockIssueAction(ID, 'Wrong project', '2026-12-15', KEY);
    expect(api.reverseStockIssue).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      {
        reason: 'Wrong project',
        occurredOn: '2026-12-15',
        lines: [{ issueLineId: LOCATION, quantity: '2.0000' }],
      },
      KEY,
    );
    expect(result.redirectTo).toBe('/inventory/issues/' + ITEM);
  });
});
