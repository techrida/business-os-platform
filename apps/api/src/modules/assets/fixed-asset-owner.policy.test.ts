import { describe, expect, it, vi } from 'vitest';
import { FixedAssetDocumentOwnerPolicy } from './fixed-asset-owner.policy';
const scope = { tenantId: 't', organizationId: 'o' };
describe('fixed asset document owner', () => {
  it('scopes resources to the owning tenant and entity', async () => {
    const load = vi.fn().mockResolvedValue({ status: 'draft', tenantId: 't', organizationId: 'o' });
    const p = new FixedAssetDocumentOwnerPolicy(load);
    await expect(p.resource(scope, 'a')).resolves.toEqual({ tenantId: 't', organizationId: 'o' });
  });
  it('allows attachment before disposal only', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({ status: 'active', tenantId: 't', organizationId: 'o' })
      .mockResolvedValueOnce({ status: 'disposed', tenantId: 't', organizationId: 'o' });
    const p = new FixedAssetDocumentOwnerPolicy(load);
    await expect(p.canAttach(scope, 'a')).resolves.toBe(true);
    await expect(p.canAttach(scope, 'a')).resolves.toBe(false);
  });
  it('hides missing records', async () => {
    const p = new FixedAssetDocumentOwnerPolicy(() => Promise.resolve(undefined));
    await expect(p.resource(scope, 'none')).resolves.toBeNull();
    await expect(p.canAttach(scope, 'none')).resolves.toBe(false);
  });
});
