import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const getMe = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({ getMe }));

import { getAccount } from './portal-account';
import type { Session } from './session';

const session = { accessToken: 'token' } as Session;
const ME = {
  id: '00000000-0000-4000-8000-000000000011',
  displayName: 'Penny Pincher',
  avatarDocumentId: null,
};

afterEach(() => getMe.mockReset());

describe('getAccount', () => {
  it('may set their picture only with the picture grant /v1/me reports', async () => {
    getMe.mockResolvedValueOnce({
      ...ME,
      permissions: [{ permission: 'profile.avatar.write', scope: 'own' }],
    });
    expect(await getAccount(session)).toMatchObject({ canSetPicture: true });

    getMe.mockResolvedValueOnce({
      ...ME,
      permissions: [{ permission: 'portal.quotation.read', scope: 'customer_org' }],
    });
    expect(await getAccount(session)).toMatchObject({ canSetPicture: false });

    // An older API without the list reads as no grants.
    getMe.mockResolvedValueOnce(ME);
    expect(await getAccount(session)).toMatchObject({ canSetPicture: false });
  });
});
