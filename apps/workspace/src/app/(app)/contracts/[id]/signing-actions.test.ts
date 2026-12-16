import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  peekSession: vi.fn(),
  sendForSignature: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: mocks.requireStaffSession,
  isStepUpRequired: () => false,
  redirectToStepUp: vi.fn(),
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/session', () => ({ peekSession: mocks.peekSession }));
vi.mock('@/lib/api-contracts', () => ({ sendForSignature: mocks.sendForSignature }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

const { sendForSignatureAction } = await import('./signing-actions');
const CONTRACT = '11111111-1111-4111-8111-111111111111';
const VERSION = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const COMPANY = '44444444-4444-4444-8444-444444444444';
const KEY = '55555555-5555-4555-8555-555555555555';
const prev = { key: KEY };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set('contractId', CONTRACT);
  data.set('versionId', VERSION);
  data.set('expectedVersion', '4');
  data.set('idempotencyKey', KEY);
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 'test-token' });
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.peekSession.mockResolvedValue(null);
  mocks.sendForSignature.mockReset().mockResolvedValue({});
  mocks.revalidatePath.mockReset();
});
afterEach(() => vi.clearAllMocks());

describe('workspace signing actions', () => {
  it('validates signers before the API call and sends the expected version and order', async () => {
    const invalid = await sendForSignatureAction(
      prev,
      form({ customerSignerId: '', companySignerId: COMPANY }),
    );
    expect(invalid.error).toMatch(/Choose one customer signer/);
    expect(mocks.sendForSignature).not.toHaveBeenCalled();

    const result = await sendForSignatureAction(
      prev,
      form({
        customerSignerId: CUSTOMER,
        companySignerId: COMPANY,
        order: 'company_first',
        expiresOn: '2027-01-31',
      }),
    );
    expect(result.saved).toBe('Sent for signature.');
    expect(mocks.sendForSignature).toHaveBeenCalledWith(
      { accessToken: 'test-token' },
      CONTRACT,
      VERSION,
      {
        signers: [
          { party: 'company', userId: COMPANY, title: null },
          { party: 'customer', userId: CUSTOMER, title: null },
        ],
        expiresOn: '2027-01-31',
        expectedVersion: 4,
      },
      KEY,
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/contracts/' + CONTRACT);
  });
});
