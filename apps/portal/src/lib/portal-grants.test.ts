import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ getMe: vi.fn() }));
vi.mock('./api', () => ({ getMe: api.getMe }));

const { portalGrantCheck } = await import('./portal-grants');

const session = { accessToken: 't' };

describe('portalGrantCheck', () => {
  it('answers the live grants, and null when they cannot be known', async () => {
    api.getMe.mockResolvedValueOnce({
      permissions: [{ permission: 'portal.users.manage', scope: 'customer_org' }],
    });
    const check = await portalGrantCheck(session);
    expect(check?.('portal.users.manage')).toBe(true);
    expect(check?.('portal.payment.submit')).toBe(false);

    api.getMe.mockResolvedValueOnce({});
    await expect(portalGrantCheck(session)).resolves.toBeNull();

    api.getMe.mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(portalGrantCheck(session)).resolves.toBeNull();
  });
});
