import { beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ createAsset: vi.fn() }));
const grants = vi.hoisted(() => ({ hasGrant: vi.fn(), getGrants: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-assets', () => api);
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn(() => Promise.resolve({ accessToken: 'test' })),
}));
vi.mock('@/lib/grants', () => grants);
import { createAssetAction } from './new/actions';
describe('asset actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    grants.getGrants.mockResolvedValue({});
    grants.hasGrant.mockReturnValue(false);
  });
  it('refuses a write without the live asset.write grant', async () => {
    const result = await createAssetAction({ status: 'idle' }, new FormData());
    expect(result).toEqual({ status: 'error', message: 'Your roles do not let you add assets.' });
    expect(api.createAsset).not.toHaveBeenCalled();
  });
});
