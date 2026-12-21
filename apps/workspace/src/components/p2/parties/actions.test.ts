import type { CreatePartyBody } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn(() => Promise.resolve({ accessToken: 't', roles: ['sales'] })),
}));

const grants = vi.hoisted(() => ({ current: new Map<string, string>() }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants.current),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));

const api = vi.hoisted(() => ({
  createParty: vi.fn(),
  attachPartyRole: vi.fn(),
  createPartyContact: vi.fn(),
  updatePartyContact: vi.fn(),
}));
vi.mock('@/lib/api-parties', () => api);

import {
  attachRoleAction,
  createContactAction,
  createPartyAction,
  updateContactAction,
} from './actions';

const PARTY = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const NEW_PARTY = '33333333-3333-4333-8333-333333333333';

function setAll(form: FormData, fields: Record<string, string | readonly string[] | undefined>) {
  for (const name of Object.keys(fields)) {
    const value = fields[name];
    if (value === undefined) continue;
    if (typeof value === 'string') form.set(name, value);
    else for (const item of value) form.append(name, item);
  }
  return form;
}

const partyFields = {
  legalName: 'Himal Traders Pvt. Ltd.',
  website: 'https://himal.example.com',
  panVatNo: '301234567',
  industry: 'Retail',
  kind: 'company',
  vatRegistered: 'on',
  'address.line': 'Balaju',
  'address.city': 'Kathmandu',
  'address.country': 'NP',
  defaultCurrency: 'NPR',
  roles: ['customer', 'vendor'],
  contactName: 'Sita Sharma',
  contactTitle: 'Finance Manager',
  contactCountry: 'NP',
  receivesBilling: 'on',
  portalContact: 'on',
  'contactEmails.0.email': 'Sita@Example.com',
  'contactEmails.0.label': 'work',
  'contactEmails.0.isPrimary': 'true',
  'contactPhones.0.country': 'NP',
  'contactPhones.0.number': '+977 9812345678',
  'contactPhones.0.label': 'mobile',
  'contactPhones.0.isPrimary': 'true',
};

const contactFields = {
  partyId: PARTY,
  fullName: 'Ram Thapa',
  title: 'Operations',
  country: 'NP',
  receivesBilling: 'on',
  isPrimary: 'on',
  'emails.0.email': 'Ram@Example.com',
  'emails.0.label': 'billing',
  'emails.0.isPrimary': 'true',
  'phones.0.country': 'NP',
  'phones.0.number': '+9779812345678',
  'phones.0.label': 'mobile',
  'phones.0.isPrimary': 'true',
};

beforeEach(() => {
  vi.clearAllMocks();
  grants.current = new Map([
    ['customer.write', 'all'],
    ['vendor.write', 'all'],
    ['partners.write', 'all'],
  ]);
  api.createParty.mockResolvedValue({ id: NEW_PARTY });
  api.attachPartyRole.mockResolvedValue({});
  api.createPartyContact.mockResolvedValue({});
  api.updatePartyContact.mockResolvedValue({});
});

describe('createPartyAction', () => {
  it('creates the party with its roles and first contact, then goes to the party page', async () => {
    const form = setAll(new FormData(), partyFields);
    await expect(createPartyAction({ errors: {} }, form)).rejects.toThrow(
      `NEXT_REDIRECT /parties/${NEW_PARTY}?created=1`,
    );
    const body = api.createParty.mock.calls[0]?.[1] as CreatePartyBody | undefined;
    expect(body).toMatchObject({
      legalName: 'Himal Traders Pvt. Ltd.',
      website: 'https://himal.example.com/',
      panVatNo: '301234567',
      industry: 'Retail',
      kind: 'company',
      vatRegistered: true,
      addressLine: 'Balaju',
      addressCity: 'Kathmandu',
      country: 'NP',
      defaultCurrency: 'NPR',
      roles: ['customer', 'vendor'],
    });
    expect(body?.contact).toMatchObject({
      fullName: 'Sita Sharma',
      title: 'Finance Manager',
      country: 'NP',
      emails: [{ email: 'sita@example.com', label: 'work', isPrimary: true }],
      phones: [
        {
          country: 'NP',
          e164: '+9779812345678',
          label: 'mobile',
          isPrimary: true,
        },
      ],
      receivesBilling: true,
      receivesProcurement: false,
      portalContact: true,
    });
    expect(revalidatePath).toHaveBeenCalledWith('/parties');
  });

  it('refuses a form with no role, or without legal name and contact name, before calling the API', async () => {
    const noRoles = setAll(new FormData(), { ...partyFields, roles: undefined });
    expect((await createPartyAction({ errors: {} }, noRoles)).errors.roles).toBe(
      'Choose at least one role.',
    );

    const missing = setAll(new FormData(), {
      ...partyFields,
      legalName: '',
      contactName: '',
    });
    const result = await createPartyAction({ errors: {} }, missing);
    expect(result.errors.legalName).toBe("Enter the organization's legal name.");
    expect(result.errors.contactName).toBe("Enter the contact's full name.");
    expect(api.createParty).not.toHaveBeenCalled();
  });

  it('refuses when the caller holds no write permission for the chosen roles', async () => {
    grants.current = new Map([['partners.read', 'all']]);
    const result = await createPartyAction({ errors: {} }, setAll(new FormData(), partyFields));
    expect(result.error).toContain('do not include changing this party');
    expect(api.createParty).not.toHaveBeenCalled();
  });

  it('words an API refusal and offers a reload when needed', async () => {
    api.createParty.mockRejectedValueOnce(new ApiError(409, 'conflict'));
    const result = await createPartyAction({ errors: {} }, setAll(new FormData(), partyFields));
    expect(result.error).toBeTruthy();
    expect(result.errors).toEqual({});
  });
});

describe('attachRoleAction', () => {
  it('attaches the role and revalidates the party', async () => {
    const form = setAll(new FormData(), { partyId: PARTY, role: 'partner' });
    const state = await attachRoleAction({}, form);
    expect(api.attachPartyRole).toHaveBeenCalledWith(expect.anything(), PARTY, 'partner');
    expect(state.saved).toBe('Partner role attached.');
    expect(revalidatePath).toHaveBeenCalledWith(`/parties/${PARTY}`);
  });

  it('refuses a bad id or unknown role without calling the API', async () => {
    expect(
      (await attachRoleAction({}, setAll(new FormData(), { partyId: 'nope', role: 'partner' })))
        .error,
    ).toBeTruthy();
    expect(
      (await attachRoleAction({}, setAll(new FormData(), { partyId: PARTY, role: 'supplier' })))
        .error,
    ).toBe('Choose a role to attach.');
    expect(api.attachPartyRole).not.toHaveBeenCalled();
  });

  it('refuses a role the caller may not write', async () => {
    grants.current = new Map([['customer.write', 'all']]);
    const state = await attachRoleAction(
      {},
      setAll(new FormData(), { partyId: PARTY, role: 'vendor' }),
    );
    expect(state.error).toContain('do not include changing this party');
    expect(api.attachPartyRole).not.toHaveBeenCalled();
  });

  it('shows the API refusal', async () => {
    api.attachPartyRole.mockRejectedValueOnce(new ApiError(409, 'conflict'));
    const state = await attachRoleAction(
      {},
      setAll(new FormData(), { partyId: PARTY, role: 'partner' }),
    );
    expect(state.error).toBeTruthy();
  });
});

describe('contact actions', () => {
  it('creates a contact with its emails, phones and R-4 flags', async () => {
    const state = await createContactAction(
      { errors: {}, savedCount: 0 },
      setAll(new FormData(), contactFields),
    );
    expect(api.createPartyContact).toHaveBeenCalledWith(
      expect.anything(),
      PARTY,
      expect.objectContaining({
        fullName: 'Ram Thapa',
        title: 'Operations',
        country: 'NP',
        isPrimary: true,
        receivesBilling: true,
        receivesProcurement: false,
        portalContact: false,
        emails: [{ email: 'ram@example.com', label: 'billing', isPrimary: true }],
        phones: [{ country: 'NP', e164: '+9779812345678', label: 'mobile', isPrimary: true }],
      }),
    );
    expect(state).toMatchObject({ saved: 'Contact added.', savedCount: 1 });
    expect(revalidatePath).toHaveBeenCalledWith(`/parties/${PARTY}`);
  });

  it('refuses a contact with no full name before calling the API', async () => {
    const state = await createContactAction(
      { errors: {}, savedCount: 0 },
      setAll(new FormData(), { ...contactFields, fullName: '' }),
    );
    expect(state.errors.fullName).toBe("Enter the contact's full name.");
    expect(state.savedCount).toBe(0);
    expect(api.createPartyContact).not.toHaveBeenCalled();
  });

  it('updates a contact with its version and replaces its email and phone lists', async () => {
    const state = await updateContactAction(
      { errors: {}, savedCount: 0 },
      setAll(new FormData(), {
        ...contactFields,
        contactId: CONTACT,
        expectedVersion: '4',
      }),
    );
    expect(api.updatePartyContact).toHaveBeenCalledWith(
      expect.anything(),
      PARTY,
      CONTACT,
      expect.objectContaining({
        expectedVersion: 4,
        fullName: 'Ram Thapa',
        emails: [{ email: 'ram@example.com', label: 'billing', isPrimary: true }],
      }),
    );
    expect(state).toMatchObject({ saved: 'Contact saved.', savedCount: 1 });
  });

  it('refuses a stale or missing update version without calling the API', async () => {
    const state = await updateContactAction(
      { errors: {}, savedCount: 0 },
      setAll(new FormData(), { ...contactFields, contactId: CONTACT, expectedVersion: '0' }),
    );
    expect(state.reload).toBe(true);
    expect(api.updatePartyContact).not.toHaveBeenCalled();
  });

  it('shows the API refusal on a save', async () => {
    api.createPartyContact.mockRejectedValueOnce(new ApiError(409, 'conflict'));
    const state = await createContactAction(
      { errors: {}, savedCount: 2 },
      setAll(new FormData(), contactFields),
    );
    expect(state.error).toBeTruthy();
    expect(state.savedCount).toBe(2);
  });
});
