import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import { __resetEnvForTests } from '@/lib/env';
import type { Session } from '@/lib/session';

import {
  attachPartyRole,
  createParty,
  createPartyContact,
  getParty,
  getPartyReadiness,
  listParties,
  listPartyContacts,
  removePartyContact,
  updateParty,
  updatePartyContact,
} from './api-parties';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';

const session: Session = {
  id: 'A'.repeat(43),
  sub: 'user-1',
  orgId: ID_A,
  orgKind: 'staff',
  roles: ['procurement'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const party = {
  id: ID_A,
  code: 'PTY-2082/83-00001',
  legalName: 'Himal Traders Pvt. Ltd.',
  website: null,
  panVatNo: '301234567',
  industry: null,
  kind: 'company',
  vatRegistered: true,
  addressLine: 'Main Road',
  addressCity: 'Kathmandu',
  country: 'NP',
  defaultCurrency: 'NPR',
  roles: ['customer'],
  aliases: [],
  version: 1,
  createdAt: '2026-11-08T05:45:00.000Z',
  updatedAt: '2026-11-08T05:45:00.000Z',
};

const contact = {
  id: ID_B,
  partyId: ID_A,
  fullName: 'Sita Sharma',
  title: null,
  email: 'sita@example.com',
  emails: [{ email: 'sita@example.com', label: 'work', isPrimary: true }],
  country: 'NP',
  phones: [{ country: 'NP', e164: '+9779812345678', label: 'mobile', isPrimary: true }],
  isPrimary: true,
  receivesBilling: false,
  receivesProcurement: false,
  portalContact: false,
  removedAt: null,
  version: 1,
};

const readiness = {
  partyId: ID_A,
  action: 'issue_tax_invoice',
  ready: false,
  issues: [{ field: 'address', message: 'Add the party address (street and city)' }],
};

const fetchMock = vi.fn<typeof fetch>();
const reply = (body: unknown, status = 200): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

/** Each call gets its own copy, so one canned answer can serve several calls. */
const answer = (r: Response): void => {
  fetchMock.mockImplementation(() => Promise.resolve(r.clone()));
};

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
  const requestInit = init ?? {};
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  return { url: href, init: requestInit, headers: new Headers(requestInit.headers) };
}

beforeEach(() => {
  vi.stubEnv('API_INTERNAL_URL', 'http://api:3001');
  for (const [k, v] of Object.entries({
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'client-123',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'proj-42',
    WORKSPACE_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://valkey.test:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  })) {
    vi.stubEnv(k, v);
  }
  __resetEnvForTests();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('listParties', () => {
  it('sends the search, repeated roles and the incomplete filter, and parses { items, total }', async () => {
    answer(reply({ items: [party], total: 41 }));
    const out = await listParties(session, {
      q: 'Himal',
      role: ['customer', 'vendor'],
      incomplete: true,
      limit: 25,
      offset: 50,
    });
    expect(out.total).toBe(41);
    expect(out.items[0]?.legalName).toBe('Himal Traders Pvt. Ltd.');
    expect(out.items[0]?.roles).toEqual(['customer']);
    const { url, headers } = lastCall();
    expect(url).toBe(
      'http://api:3001/v1/parties?q=Himal&role=customer&role=vendor&incomplete=true&limit=25&offset=50',
    );
    expect(headers.get('authorization')).toBe('Bearer eyJ.secret-access-token.sig');
  });

  it('accepts one role and sends the false incomplete filter', async () => {
    answer(reply({ items: [], total: 0 }));
    await listParties(session, { role: 'partner', incomplete: false });
    expect(lastCall().url).toBe('http://api:3001/v1/parties?role=partner&incomplete=false');
  });

  it('leaves empty filters out of the query', async () => {
    answer(reply({ items: [], total: 0 }));
    await listParties(session, { q: '' });
    expect(lastCall().url).toBe('http://api:3001/v1/parties');
  });

  it('refuses an unknown role before it is sent', () => {
    expect(() => listParties(session, { role: ['weird'] as never })).toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 502 for a party that breaks the contract', async () => {
    answer(reply({ items: [{ ...party, kind: 'individual' }], total: 1 }));
    const e = await listParties(session).catch((x: unknown) => x);
    expect((e as ApiError).status).toBe(502);
  });

  it('keeps the API status and body on a refusal', async () => {
    answer(reply({ error: { code: 'forbidden' } }, 403));
    const e = await listParties(session).catch((x: unknown) => x);
    expect((e as ApiError).status).toBe(403);
  });
});

describe('organizations', () => {
  it('reads one party', async () => {
    answer(reply(party));
    expect(await getParty(session, ID_A)).toEqual(party);
    expect(lastCall().url).toBe(`http://api:3001/v1/parties/${ID_A}`);
  });

  it('creates a party with the body it was given', async () => {
    answer(reply(party, 201));
    await createParty(session, {
      legalName: 'Himal Traders Pvt. Ltd.',
      country: 'NP',
      vatRegistered: false,
      roles: ['customer'],
      contact: {
        fullName: 'Sita Sharma',
        country: 'NP',
        phones: [],
        receivesBilling: false,
        receivesProcurement: false,
        portalContact: false,
      },
    });
    const { url, init, headers } = lastCall();
    expect(url).toBe('http://api:3001/v1/parties');
    expect(init.method).toBe('POST');
    expect(headers.get('idempotency-key')).toBeNull();
    expect(JSON.parse(init.body as string)).toMatchObject({
      legalName: 'Himal Traders Pvt. Ltd.',
      roles: ['customer'],
      contact: { fullName: 'Sita Sharma' },
    });
  });

  it('answers 502 when a created party breaks the contract', async () => {
    answer(reply({ ...party, code: '' }, 201));
    const e = await createParty(session, {
      legalName: 'Himal',
      country: 'NP',
      vatRegistered: false,
      roles: ['customer'],
      contact: {
        fullName: 'Sita',
        country: 'NP',
        phones: [],
        receivesBilling: false,
        receivesProcurement: false,
        portalContact: false,
      },
    }).catch((x: unknown) => x);
    expect((e as ApiError).status).toBe(502);
  });

  it('updates a party with its version and no key', async () => {
    answer(reply(party));
    await updateParty(session, ID_A, { expectedVersion: 3, vatRegistered: false });
    const { url, init, headers } = lastCall();
    expect(url).toBe(`http://api:3001/v1/parties/${ID_A}`);
    expect(init.method).toBe('PATCH');
    expect(headers.get('idempotency-key')).toBeNull();
    expect(JSON.parse(init.body as string)).toEqual({
      expectedVersion: 3,
      vatRegistered: false,
    });
  });

  it('attaches a role', async () => {
    answer(reply(party));
    await attachPartyRole(session, ID_A, 'vendor');
    expect(lastCall().url).toBe(`http://api:3001/v1/parties/${ID_A}/roles`);
    expect(lastCall().init.method).toBe('POST');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ role: 'vendor' });
  });

  it('refuses an unknown role before it is sent', () => {
    expect(() => attachPartyRole(session, ID_A, 'weird' as never)).toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('encodes an id so it cannot climb out of the route', async () => {
    answer(reply(party));
    await getParty(session, '../x');
    expect(lastCall().url).toBe('http://api:3001/v1/parties/..%2Fx');
    expect(() => getParty(session, '..')).toThrow(ApiError);
  });
});

describe('contacts', () => {
  it('lists a bare contact array', async () => {
    answer(reply([contact]));
    const [first] = await listPartyContacts(session, ID_A);
    expect(first?.fullName).toBe('Sita Sharma');
    expect(first?.emails[0]?.email).toBe('sita@example.com');
    expect(lastCall().url).toBe(`http://api:3001/v1/parties/${ID_A}/contacts`);
  });

  it('answers 502 for a contact whose emails have no primary or two primaries', async () => {
    for (const emails of [
      [{ email: 'sita@example.com', label: 'work', isPrimary: false }],
      [
        { email: 'sita@example.com', label: 'work', isPrimary: true },
        { email: 'billing@example.com', label: 'billing', isPrimary: true },
      ],
    ]) {
      answer(reply([{ ...contact, emails }]));
      const e = await listPartyContacts(session, ID_A).catch((x: unknown) => x);
      expect((e as ApiError).status).toBe(502);
    }
  });

  it('creates a contact', async () => {
    answer(reply(contact, 201));
    await createPartyContact(session, ID_A, {
      fullName: 'Sita Sharma',
      country: 'NP',
      phones: [],
      receivesBilling: false,
      receivesProcurement: false,
      portalContact: false,
      isPrimary: false,
      emails: [{ email: 'sita@example.com', label: 'work', isPrimary: true }],
    });
    expect(lastCall().url).toBe(`http://api:3001/v1/parties/${ID_A}/contacts`);
    expect(lastCall().init.method).toBe('POST');
    expect(JSON.parse(lastCall().init.body as string)).toMatchObject({
      fullName: 'Sita Sharma',
      emails: [{ email: 'sita@example.com', label: 'work', isPrimary: true }],
    });
  });

  it('updates a contact and removes it with its version', async () => {
    answer(reply(contact));
    await updatePartyContact(session, ID_A, ID_B, {
      expectedVersion: 2,
      receivesBilling: true,
    });
    expect(lastCall().url).toBe(`http://api:3001/v1/parties/${ID_A}/contacts/${ID_B}`);
    expect(lastCall().init.method).toBe('PATCH');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      expectedVersion: 2,
      receivesBilling: true,
    });

    answer(new Response(null, { status: 204 }));
    await expect(removePartyContact(session, ID_A, ID_B, 3)).resolves.toBeUndefined();
    expect(lastCall().url).toBe(`http://api:3001/v1/parties/${ID_A}/contacts/${ID_B}`);
    expect(lastCall().init.method).toBe('DELETE');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ expectedVersion: 3 });
  });

  it('keeps the API status on a refused removal', async () => {
    answer(reply({ error: { code: 'last_contact' } }, 409));
    const e = await removePartyContact(session, ID_A, ID_B, 1).catch((x: unknown) => x);
    expect((e as ApiError).status).toBe(409);
  });
});

describe('readiness', () => {
  it('reads one action and every action', async () => {
    answer(reply(readiness));
    expect(await getPartyReadiness(session, ID_A, 'issue_tax_invoice')).toEqual(readiness);
    expect(lastCall().url).toBe(
      `http://api:3001/v1/parties/${ID_A}/readiness?action=issue_tax_invoice`,
    );

    answer(reply([readiness]));
    expect(await getPartyReadiness(session, ID_A)).toEqual([readiness]);
    expect(lastCall().url).toBe(`http://api:3001/v1/parties/${ID_A}/readiness`);
  });

  it('answers 502 for a readiness row that breaks the contract', async () => {
    answer(reply({ ...readiness, action: 'invent_invoice' }));
    const e = await getPartyReadiness(session, ID_A, 'issue_tax_invoice').catch((x: unknown) => x);
    expect((e as ApiError).status).toBe(502);
    answer(reply({ ...readiness }));
    const all = await getPartyReadiness(session, ID_A).catch((x: unknown) => x);
    expect((all as ApiError).status).toBe(502);
  });
});
