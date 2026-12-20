import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  sameOrigin: vi.fn(),
  session: vi.fn(),
  grant: vi.fn(),
}));
vi.mock('@/components/p2/customers/api', () => ({ createCustomer: mocks.create }));
vi.mock('@/lib/bff', () => ({
  isSameOrigin: mocks.sameOrigin,
  forbiddenOrigin: () => new Response(null, { status: 403 }),
  routeSession: mocks.session,
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  errorResponse: () => new Response(null, { status: 502 }),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map()),
  hasGrant: mocks.grant,
}));

const body = {
  legalName: 'New customer',
  country: 'NP',
  address: { line: 'Street', city: 'Kathmandu' },
  contact: { fullName: 'Customer contact', email: 'contact@example.com', country: 'NP' },
};
const req = (data: unknown = body) =>
  new Request('https://workspace.example/api/customers', {
    method: 'POST',
    headers: { 'idempotency-key': 'test-key' },
    body: JSON.stringify(data),
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.sameOrigin.mockReturnValue(true);
  mocks.session.mockResolvedValue({ roles: ['pmo'] });
  mocks.grant.mockReturnValue(true);
  mocks.create.mockResolvedValue({ id: 'customer' });
});

it('checks the live customer.write grant and forwards the validated body and key', async () => {
  expect((await POST(req())).status).toBe(201);
  expect(mocks.grant).toHaveBeenCalledWith(expect.any(Map), 'customer.write');
  expect(mocks.create).toHaveBeenCalledWith(
    { roles: ['pmo'] },
    {
      ...body,
      relationship: 'prospect',
      contact: { ...body.contact, phones: [] },
    },
    'test-key',
  );
});
it('accepts a customer with only the organization and contact names, leaving address, email and website out', async () => {
  const minimal = {
    legalName: 'New customer',
    contact: { fullName: 'Customer contact', country: 'NP' },
  };
  expect((await POST(req(minimal))).status).toBe(201);
  expect(mocks.create).toHaveBeenCalledWith(
    { roles: ['pmo'] },
    {
      legalName: 'New customer',
      country: 'NP',
      relationship: 'prospect',
      contact: { fullName: 'Customer contact', country: 'NP', phones: [] },
    },
    'test-key',
  );
});
it('does not create without the live grant', async () => {
  mocks.grant.mockReturnValue(false);
  expect((await POST(req())).status).toBe(403);
  expect(mocks.create).not.toHaveBeenCalled();
});
it('rejects invalid customer details without forwarding them', async () => {
  expect((await POST(req({ legalName: 'New customer' }))).status).toBe(400);
  expect(mocks.create).not.toHaveBeenCalled();
});
it('rejects cross-origin requests', async () => {
  mocks.sameOrigin.mockReturnValue(false);
  expect((await POST(req())).status).toBe(403);
  expect(mocks.create).not.toHaveBeenCalled();
});
