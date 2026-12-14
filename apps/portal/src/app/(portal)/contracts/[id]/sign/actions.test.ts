import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const getSession = vi.fn<() => Promise<unknown>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const signPortalContract = vi.fn();
const declinePortalContract = vi.fn();
const requestSigningCode = vi.fn();
const apiErrorCode = vi.fn<(error: unknown) => string | null>(() => null);
vi.mock('@/lib/api.contracts', () => ({
  signPortalContract,
  declinePortalContract,
  requestSigningCode,
  apiErrorCode,
}));
const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath }));

const { signAction, declineAction, requestCodeAction } = await import('./actions');
const ID = '00000000-0000-4000-8000-000000000001';
const session = { accessToken: 'test-token', orgKind: 'customer', partyId: ID };

beforeEach(() => {
  getSession.mockResolvedValue(session);
  signPortalContract.mockReset();
  declinePortalContract.mockReset();
  requestSigningCode.mockReset();
  apiErrorCode.mockReset().mockReturnValue(null);
  revalidatePath.mockReset();
});
afterEach(() => vi.clearAllMocks());

describe('portal contract sign actions', () => {
  it('validates before calling the API and uses approved customer wording for API errors', async () => {
    expect(await signAction('bad-id', {})).toEqual({
      ok: false,
      error: 'Reload the page and try again.',
    });
    expect(signPortalContract).not.toHaveBeenCalled();
    apiErrorCode.mockReturnValue('document_hash_mismatch');
    signPortalContract.mockRejectedValue(new Error('internal version 51'));
    const result = await signAction(ID, {
      method: 'typed',
      typedName: 'Signer',
      consent: true,
      consentTextVersion: '2026-12',
      documentSha256: 'a'.repeat(64),
      code: '480913',
    });
    expect(result).toEqual({
      ok: false,
      error: 'The contract changed after you opened it. Reload the page and read it again.',
      reload: true,
    });
    expect(JSON.stringify(result)).not.toContain('internal version');
  });

  it('requires a decline reason and requests a code only for a valid contract id', async () => {
    expect(await declineAction(ID, '   ')).toEqual({
      ok: false,
      error: 'Enter a reason before declining.',
    });
    expect(declinePortalContract).not.toHaveBeenCalled();
    requestSigningCode.mockResolvedValue({
      sentTo: 's***@example.test',
      expiresAt: '2026-12-14T10:00:00Z',
    });
    await expect(requestCodeAction(ID)).resolves.toMatchObject({
      ok: true,
      sentTo: 's***@example.test',
    });
    await expect(requestCodeAction('not-a-uuid')).resolves.toEqual({
      ok: false,
      error: 'Reload the page and try again.',
    });
    expect(requestSigningCode).toHaveBeenCalledTimes(1);
  });
});
