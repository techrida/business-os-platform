import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  commitStockImport: vi.fn(),
  discardStockImport: vi.fn(),
  stockImportFailureMessage: vi.fn((error: unknown) =>
    error instanceof Error ? error.message : 'The file could not be checked. Try again.',
  ),
}));
const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(() => Promise.resolve({ accessToken: 'test' })),
  revalidatePath: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`REDIRECT:${path}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-stock-imports', () => api);
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));

import { commitStockImportAction } from './actions';

const batchId = '11111111-1111-4111-8111-111111111111';

beforeEach(() => vi.clearAllMocks());

describe('stock import actions', () => {
  it('commit redirects to the batch and a failure returns the message', async () => {
    api.commitStockImport.mockResolvedValue({ id: batchId });
    await expect(commitStockImportAction(batchId, 'items')).rejects.toThrow(
      `REDIRECT:/inventory/items/import?kind=items&batch=${batchId}`,
    );
    expect(api.commitStockImport).toHaveBeenCalledWith({ accessToken: 'test' }, batchId);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/inventory/items/import');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/inventory/items');

    api.commitStockImport.mockRejectedValueOnce(new Error('No row is ready to import.'));
    await expect(commitStockImportAction(batchId, 'items')).resolves.toEqual({
      error: 'No row is ready to import.',
    });
  });
});
