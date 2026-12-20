import type { CustomerDetail } from './api';
import type { PartyDto } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({ roles: ['sales'] }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { revalidatePath } = await import('next/cache');
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
// The live grants from /v1/me; a test swaps them to act as a role an admin edited.
const grants = vi.hoisted(() => ({ live: new Map<string, string>([['customer.write', 'all']]) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants.live),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));

const api = vi.hoisted(() => ({
  createCustomer: vi.fn(),
  getCustomerDetail: vi.fn(),
  grantCustomerPortalAccess: vi.fn(),
  listCustomers: vi.fn(),
  setRemindersOptOut: vi.fn(),
  updateCustomer: vi.fn(),
}));
vi.mock('./api', () => api);

const parties = vi.hoisted(() => ({
  createPartyContact: vi.fn(),
  getParty: vi.fn(),
  removePartyContact: vi.fn(),
  updateParty: vi.fn(),
  updatePartyContact: vi.fn(),
}));
vi.mock('@/lib/api-parties', () => parties);

const {
  addContactAction,
  createCustomerAction,
  invitePortalAdminAction,
  removeContactAction,
  setRemindersOptOutAction,
  updateContactAction,
  updateCustomerAction,
} = await import('./actions');

const ID = '11111111-1111-4111-8111-111111111111';
const IDEM = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const WHEN = '2026-11-08T05:45:00.000Z';

const apiError = (status: number, code: string) =>
  new ApiError(status, 'x', {
    error: { code, message: 'internal wording', correlationId: 'corr-12345678' },
  });

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const createForm = () =>
  form({
    legalName: 'Himalayan Construction Pvt. Ltd.',
    website: '',
    kind: 'company',
    relationship: 'prospect',
    'address.line': 'Balaju',
    'address.city': 'Kathmandu',
    'address.country': 'NP',
    contactName: 'Sita Rai',
    contactCountry: 'NP',
    ackDuplicates: 'yes',
    idempotencyKey: IDEM,
  });

function createFormWithEmail(): FormData {
  const f = createForm();
  f.set('contactEmails.0.email', 'sita@himalayan.example');
  f.set('contactEmails.0.label', 'work');
  f.set('contactEmails.0.isPrimary', 'true');
  return f;
}

beforeEach(() => {
  vi.resetAllMocks();
  grants.live = new Map([['customer.write', 'all']]);
  api.listCustomers.mockResolvedValue({ items: [], total: 0 });
});

describe('the live grants, not the role defaults (audit #5)', () => {
  it('refuses a sales user whose customer.write an admin removed, before calling the API', async () => {
    // The session still says `sales`, whose defaults include customer.write; the live grants do not.
    grants.live = new Map([['customer.read', 'all']]);
    const created = await createCustomerAction({ key: IDEM, errors: {} }, createFormWithEmail());
    expect(created.error).toMatch(/do not include changing customers/i);
    const contact = await addContactAction(
      { key: IDEM, errors: {}, savedCount: 0 },
      form({ customerId: ID, fullName: 'Sita Rai', country: 'NP', idempotencyKey: IDEM }),
    );
    expect(contact.error).toMatch(/do not include changing customers/i);
    expect(api.createCustomer).not.toHaveBeenCalled();
    expect(parties.createPartyContact).not.toHaveBeenCalled();
  });
});

describe('createCustomerAction', () => {
  it('says another customer has the PAN/VAT number, and rotates the key', async () => {
    api.createCustomer.mockRejectedValue(apiError(409, 'duplicate_pan_vat'));
    const res = await createCustomerAction({ key: IDEM, errors: {} }, createFormWithEmail());
    expect(res.error).toBe('Another customer already has this PAN/VAT number.');
    expect(res.key).not.toBe(IDEM);
    expect(parties.updateParty).not.toHaveBeenCalled();
  });

  it('sends the customer and its first contact in one create', async () => {
    api.createCustomer.mockResolvedValue({ id: ID });
    await expect(
      createCustomerAction({ key: IDEM, errors: {} }, createFormWithEmail()),
    ).rejects.toThrow(`redirect /customers/${ID}?created=1`);
    expect(api.createCustomer).toHaveBeenCalledTimes(1);
    expect(api.createCustomer.mock.calls[0]?.[1]).toMatchObject({
      legalName: 'Himalayan Construction Pvt. Ltd.',
      contact: {
        fullName: 'Sita Rai',
        emails: [{ email: 'sita@himalayan.example', label: 'work', isPrimary: true }],
      },
    });
    expect(parties.updateParty).not.toHaveBeenCalled();
  });

  it('sets a sole proprietor kind on the unified party right after creating', async () => {
    api.createCustomer.mockResolvedValue({ id: ID });
    parties.updateParty.mockResolvedValue({ id: ID, kind: 'proprietor', version: 2 });
    const f = createFormWithEmail();
    f.set('kind', 'proprietor');
    await expect(createCustomerAction({ key: IDEM, errors: {} }, f)).rejects.toThrow(/redirect/);
    expect(parties.updateParty).toHaveBeenCalledWith(expect.anything(), ID, {
      kind: 'proprietor',
      expectedVersion: 1,
    });
  });

  it("sends the address country as the customer's country and the first contact's two phones", async () => {
    api.createCustomer.mockResolvedValue({ id: ID });
    const f = createFormWithEmail();
    f.set('address.country', 'IN');
    f.set('kind', 'foreign');
    f.set('contactCountry', 'US');
    f.set('contactPhones.0.number', '+9779812345678');
    f.set('contactPhones.0.country', 'NP');
    f.set('contactPhones.0.label', '');
    f.set('contactPhones.0.isPrimary', 'false');
    f.set('contactPhones.1.number', '+14155552671');
    f.set('contactPhones.1.country', 'US');
    f.set('contactPhones.1.label', 'work');
    f.set('contactPhones.1.isPrimary', 'true');
    await expect(createCustomerAction({ key: IDEM, errors: {} }, f)).rejects.toThrow(/redirect/);
    expect(api.createCustomer.mock.calls[0]?.[1]).toMatchObject({
      country: 'IN',
      address: { line: 'Balaju', city: 'Kathmandu' },
      contact: {
        country: 'US',
        phones: [
          { country: 'NP', e164: '+9779812345678', isPrimary: false },
          { country: 'US', e164: '+14155552671', label: 'work', isPrimary: true },
        ],
      },
    });
    expect(parties.updateParty).not.toHaveBeenCalled();
  });

  it('leaves the address out when both street and city are blank', async () => {
    api.createCustomer.mockResolvedValue({ id: ID });
    const f = createFormWithEmail();
    f.set('address.line', '');
    f.set('address.city', '');
    await expect(createCustomerAction({ key: IDEM, errors: {} }, f)).rejects.toThrow(/redirect/);
    expect(api.createCustomer.mock.calls[0]?.[1]).not.toHaveProperty('address');
  });

  it('refuses an address without a country before calling the API', async () => {
    const f = createFormWithEmail();
    f.delete('address.country');
    const res = await createCustomerAction({ key: IDEM, errors: {} }, f);
    // Only the country is refused: the line and city posted under `address.` were read.
    expect(res.errors).toEqual({ country: "Choose the company's country." });
    expect(api.createCustomer).not.toHaveBeenCalled();
  });

  it('refuses a Nepal customer with an 8-digit PAN, and saves a foreign one without a PAN', async () => {
    const short = createFormWithEmail();
    short.set('panVatNo', '30123456');
    const refused = await createCustomerAction({ key: IDEM, errors: {} }, short);
    expect(refused.errors.panVatNo).toMatch(/9 digits/);
    expect(api.createCustomer).not.toHaveBeenCalled();

    api.createCustomer.mockResolvedValue({ id: ID });
    const foreign = createFormWithEmail();
    foreign.set('address.country', 'IN');
    foreign.set('kind', 'foreign');
    await expect(createCustomerAction({ key: IDEM, errors: {} }, foreign)).rejects.toThrow(
      /redirect/,
    );
    expect(api.createCustomer.mock.calls[0]?.[1]).toMatchObject({ country: 'IN' });
  });

  it('puts a bad phone back on the row the form posted it in', async () => {
    const f = createFormWithEmail();
    f.set('contactPhones.0.number', '');
    f.set('contactPhones.0.country', 'NP');
    f.set('contactPhones.0.isPrimary', 'true');
    f.set('contactPhones.1.number', '+14155552671');
    f.set('contactPhones.1.country', 'NP');
    f.set('contactPhones.1.isPrimary', 'false');
    const res = await createCustomerAction({ key: IDEM, errors: {} }, f);
    const errors = res.errors as { phoneRows?: (string | undefined)[] };
    expect(errors.phoneRows?.[0]).toBeUndefined();
    expect(errors.phoneRows?.[1]).toMatch(/Nepal number starts with \+977/);
    expect(api.createCustomer).not.toHaveBeenCalled();
  });

  it('refuses a customer without a first contact full name (Q-2), but allows no email', async () => {
    const unnamed = createFormWithEmail();
    unnamed.delete('contactName');
    const res = await createCustomerAction({ key: IDEM, errors: {} }, unnamed);
    expect(res.errors.contactName).toMatch(/full name/i);
    expect(api.createCustomer).not.toHaveBeenCalled();

    api.createCustomer.mockResolvedValue({ id: ID });
    await expect(createCustomerAction({ key: IDEM, errors: {} }, createForm())).rejects.toThrow(
      /redirect/,
    );
    expect(api.createCustomer.mock.calls[0]?.[1]).toMatchObject({
      contact: { fullName: 'Sita Rai', emails: [] },
    });
  });
});

describe('addContactAction', () => {
  it('turns a lost race for the main contact into a toast, keeps the form and reloads the page data', async () => {
    parties.createPartyContact.mockRejectedValue(apiError(409, 'primary_contact_exists'));
    const res = await addContactAction(
      { key: IDEM, errors: {}, savedCount: 0 },
      form({
        customerId: ID,
        fullName: 'Sita Rai',
        country: 'NP',
        isPrimary: 'on',
        idempotencyKey: IDEM,
      }),
    );
    expect(res.primaryTaken).toMatch(/already has a main contact/i);
    expect(res.error).toBeUndefined();
    expect(res.savedCount).toBe(0);
    expect(revalidatePath).toHaveBeenCalledWith(`/customers/${ID}`);
  });

  it('needs an email when the form asks for one, before calling the API', async () => {
    const res = await addContactAction(
      { key: IDEM, errors: {}, savedCount: 0 },
      form({
        customerId: ID,
        fullName: 'Sita Rai',
        country: 'NP',
        requireEmail: 'yes',
        idempotencyKey: IDEM,
      }),
    );
    expect(res.errors.emails).toMatch(/invitation can be sent/i);
    expect(parties.createPartyContact).not.toHaveBeenCalled();
  });

  it("sends the contact's country, two phones and the email list intact", async () => {
    parties.createPartyContact.mockResolvedValue({ id: ID });
    await addContactAction(
      { key: IDEM, errors: {}, savedCount: 0 },
      form({
        customerId: ID,
        fullName: 'Sita Rai',
        country: 'IN',
        'emails.0.email': 'Sita@X.example',
        'emails.0.label': 'billing',
        'emails.0.isPrimary': 'true',
        'phones.0.number': '+9779812345678',
        'phones.0.country': 'NP',
        'phones.0.isPrimary': 'true',
        'phones.1.number': '+14155552671',
        'phones.1.country': 'US',
        'phones.1.label': 'mobile',
        'phones.1.isPrimary': 'false',
        idempotencyKey: IDEM,
      }),
    );
    expect(parties.createPartyContact.mock.calls[0]?.[1]).toBe(ID);
    expect(parties.createPartyContact.mock.calls[0]?.[2]).toEqual({
      fullName: 'Sita Rai',
      country: 'IN',
      isPrimary: false,
      receivesBilling: false,
      receivesProcurement: false,
      portalContact: false,
      emails: [{ email: 'sita@x.example', label: 'billing', isPrimary: true }],
      phones: [
        { country: 'NP', e164: '+9779812345678', isPrimary: true },
        { country: 'US', e164: '+14155552671', label: 'mobile', isPrimary: false },
      ],
    });
  });

  it('hands back a saved message (shown as a toast) and resets the form', async () => {
    parties.createPartyContact.mockResolvedValue({ id: ID });
    const res = await addContactAction(
      { key: IDEM, errors: {}, savedCount: 2 },
      form({
        customerId: ID,
        fullName: 'Sita Rai',
        country: 'NP',
        'emails.0.email': 'sita@x.example',
        idempotencyKey: IDEM,
      }),
    );
    expect(res.saved).toBe('Sita Rai was added.');
    expect(res.savedCount).toBe(3);
  });
});

describe('C31 contact edit, removal and reminder opt-out', () => {
  const CONTACT = '22222222-2222-4222-8222-222222222222';

  it('updates, removes and opts out with the words the API refusals need', async () => {
    parties.updatePartyContact.mockResolvedValue({ id: CONTACT });
    const editForm = () =>
      form({
        customerId: ID,
        contactId: CONTACT,
        expectedVersion: '3',
        fullName: 'Sita Rai',
        title: 'Accounts',
        country: 'NP',
        'emails.0.email': 'sita@x.example',
        'emails.0.label': 'work',
        'emails.0.isPrimary': 'true',
        receivesBilling: 'on',
        idempotencyKey: IDEM,
      });
    const saved = await updateContactAction({ key: IDEM, errors: {}, savedCount: 0 }, editForm());
    expect(saved.saved).toBe('Sita Rai was saved.');
    expect(parties.updatePartyContact.mock.calls[0]?.slice(1)).toEqual([
      ID,
      CONTACT,
      {
        fullName: 'Sita Rai',
        title: 'Accounts',
        country: 'NP',
        phones: [],
        emails: [{ email: 'sita@x.example', label: 'work', isPrimary: true }],
        receivesBilling: true,
        expectedVersion: 3,
      },
    ]);

    parties.updatePartyContact.mockRejectedValue(apiError(409, 'last_primary_contact'));
    const kept = await updateContactAction({ key: IDEM, errors: {}, savedCount: 1 }, editForm());
    expect(kept.error).toBe('Choose another primary contact first.');

    parties.removePartyContact.mockResolvedValue(undefined);
    const removed = await removeContactAction(
      {},
      form({ customerId: ID, contactId: CONTACT, expectedVersion: '3' }),
    );
    expect(removed).toEqual({ done: true });
    expect(parties.removePartyContact.mock.calls[0]?.slice(1)).toEqual([ID, CONTACT, 3]);

    parties.removePartyContact.mockRejectedValue(apiError(409, 'last_contact'));
    const last = await removeContactAction(
      {},
      form({ customerId: ID, contactId: CONTACT, expectedVersion: '3' }),
    );
    expect(last.error).toMatch(/needs at least one contact/i);

    const noReason = await setRemindersOptOutAction(
      {},
      form({ customerId: ID, expectedVersion: '2', optOut: 'on', reason: '  ' }),
    );
    expect(noReason.errors?.reason).toBe('Say why reminders should stop.');
    expect(api.setRemindersOptOut).not.toHaveBeenCalled();
  });
});

describe('updateCustomerAction', () => {
  const original: CustomerDetail = {
    id: ID,
    number: 'PTY-2082/83-00001',
    legalName: 'Old name',
    website: null,
    panVatNo: null,
    industry: null,
    relationship: 'prospect',
    ownerUserId: null,
    defaultCurrency: 'NPR',
    country: 'NP',
    address: { line: 'Balaju', city: 'Kathmandu' },
    mergedIntoId: null,
    version: 2,
    createdAt: WHEN,
    updatedAt: WHEN,
  };
  const party = (over: Partial<PartyDto> = {}): PartyDto => ({
    id: ID,
    code: 'PTY-2082/83-00001',
    legalName: 'Old name',
    website: null,
    panVatNo: null,
    industry: null,
    kind: 'company',
    vatRegistered: false,
    addressLine: 'Balaju',
    addressCity: 'Kathmandu',
    country: 'NP',
    defaultCurrency: 'NPR',
    roles: ['customer'],
    aliases: [],
    version: 5,
    createdAt: WHEN,
    updatedAt: WHEN,
    ...over,
  });
  const editForm = (over: Record<string, string> = {}) =>
    form({
      customerId: ID,
      expectedVersion: '2',
      partyVersion: '5',
      legalName: 'New name',
      website: '',
      kind: 'company',
      panVatNo: '',
      industry: '',
      relationship: 'prospect',
      defaultCurrency: 'NPR',
      'address.line': 'Balaju',
      'address.city': 'Kathmandu',
      'address.country': 'NP',
      ...over,
    });

  beforeEach(() => {
    api.getCustomerDetail.mockResolvedValue(original);
    parties.getParty.mockResolvedValue(party());
  });

  it('shows the real duplicate PAN/VAT sentence, not "someone else changed this"', async () => {
    api.updateCustomer.mockRejectedValue(apiError(409, 'duplicate_pan_vat'));
    const res = await updateCustomerAction({ key: IDEM, errors: {} }, editForm());
    expect(res.error).toBe('Another customer already has this PAN/VAT number.');
    expect(res.reload).toBeUndefined();
  });

  it('a save with nothing changed is a neutral notice, not an error (R6Q5)', async () => {
    const res = await updateCustomerAction(
      { key: IDEM, errors: {} },
      editForm({ legalName: 'Old name' }),
    );
    expect(api.updateCustomer).not.toHaveBeenCalled();
    expect(parties.updateParty).not.toHaveBeenCalled();
    expect(res.error).toBeUndefined();
    expect(res.notice).toBe('Nothing changed, so there is nothing to save.');
  });

  it('saves a verified customer whose disabled country control posts nothing (R6AE)', async () => {
    api.getCustomerDetail.mockResolvedValue({
      ...original,
      verification: { exists: true, approved: true },
    });
    api.updateCustomer.mockResolvedValue({ ...original, industry: 'Retail' });
    const f = editForm({ legalName: 'Old name', industry: 'Retail' });
    f.delete('address.country');
    await expect(updateCustomerAction({ key: IDEM, errors: {} }, f)).rejects.toThrow(
      `redirect /customers/${ID}?saved=1`,
    );
    expect(api.updateCustomer).toHaveBeenCalled();
  });

  it('refuses an identity change on a verified customer before calling either API', async () => {
    api.getCustomerDetail.mockResolvedValue({
      ...original,
      verification: { exists: true, approved: true },
    });
    const res = await updateCustomerAction({ key: IDEM, errors: {} }, editForm());
    expect(res.error).toMatch(/verified/);
    expect(api.updateCustomer).not.toHaveBeenCalled();
    expect(parties.updateParty).not.toHaveBeenCalled();
  });

  it('keeps the reload wording for a plain version conflict', async () => {
    api.updateCustomer.mockRejectedValue(apiError(409, 'conflict'));
    const res = await updateCustomerAction({ key: IDEM, errors: {} }, editForm());
    expect(res.error).toMatch(/Someone else changed this customer/);
    expect(res.reload).toBe(true);
  });

  it('changes the kind on the unified party with the party version, without touching the customer route', async () => {
    parties.updateParty.mockResolvedValue(party({ kind: 'proprietor', version: 6 }));
    await expect(
      updateCustomerAction(
        { key: IDEM, errors: {} },
        editForm({ legalName: 'Old name', kind: 'proprietor' }),
      ),
    ).rejects.toThrow(`redirect /customers/${ID}?saved=1`);
    expect(parties.updateParty).toHaveBeenCalledWith(expect.anything(), ID, {
      kind: 'proprietor',
      expectedVersion: 5,
    });
    expect(api.updateCustomer).not.toHaveBeenCalled();
  });

  it('clears the website on the unified party when the edit blanks it', async () => {
    api.getCustomerDetail.mockResolvedValue({ ...original, website: 'https://old.example/' });
    parties.getParty.mockResolvedValue(party({ website: 'https://old.example/' }));
    parties.updateParty.mockResolvedValue(party({ website: null, version: 6 }));
    await expect(
      updateCustomerAction(
        { key: IDEM, errors: {} },
        editForm({ legalName: 'Old name', website: '' }),
      ),
    ).rejects.toThrow(/redirect/);
    expect(parties.updateParty).toHaveBeenCalledWith(expect.anything(), ID, {
      website: null,
      expectedVersion: 5,
    });
    expect(api.updateCustomer).not.toHaveBeenCalled();
  });

  it('re-reads the party version after a country change, then sets a non-derived proprietor kind', async () => {
    api.getCustomerDetail.mockResolvedValue({ ...original, country: 'IN' });
    parties.getParty
      .mockResolvedValueOnce(party({ country: 'IN', kind: 'foreign', version: 5 }))
      .mockResolvedValueOnce(party({ country: 'NP', kind: 'company', version: 6 }));
    api.updateCustomer.mockResolvedValue({ ...original, country: 'NP' });
    await expect(
      updateCustomerAction(
        { key: IDEM, errors: {} },
        editForm({ legalName: 'Old name', kind: 'proprietor', 'address.country': 'NP' }),
      ),
    ).rejects.toThrow(/redirect/);
    expect(api.updateCustomer).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      expect.objectContaining({ country: 'NP', expectedVersion: 2 }),
    );
    expect(parties.updateParty).toHaveBeenCalledWith(expect.anything(), ID, {
      kind: 'proprietor',
      expectedVersion: 6,
    });
  });

  it('requires a party version before changing the kind', async () => {
    const res = await updateCustomerAction(
      { key: IDEM, errors: {} },
      editForm({ legalName: 'Old name', kind: 'proprietor', partyVersion: '' }),
    );
    expect(res.error).toMatch(/incomplete/i);
    expect(res.reload).toBe(true);
    expect(parties.updateParty).not.toHaveBeenCalled();
  });
});

describe('invitePortalAdminAction (F1-Q31)', () => {
  const CONTACT = '33333333-3333-4333-8333-333333333333';
  const start = { key: IDEM, errors: {}, savedCount: 0 };
  const invite = (fields: Record<string, string> = {}) =>
    invitePortalAdminAction(
      start,
      form({ customerId: ID, contactId: CONTACT, idempotencyKey: IDEM, ...fields }),
    );

  it('sends the chosen contact id (never an email) under the page key, and confirms with a toast', async () => {
    api.grantCustomerPortalAccess.mockResolvedValue({ email: 'ana@acme.test', inviteSent: true });
    const out = await invite();
    expect(api.grantCustomerPortalAccess).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      CONTACT,
      IDEM,
    );
    expect(out).toMatchObject({
      saved: 'Portal access granted. An invitation was sent to ana@acme.test.',
      savedCount: 1,
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/customers/${ID}`);
  });

  it('asks for a contact before calling the API', async () => {
    const out = await invite({ contactId: '' });
    expect(out.errors.contactId).toBe('Choose which contact gets portal access.');
    expect(api.grantCustomerPortalAccess).not.toHaveBeenCalled();
  });

  it.each([
    [
      'first_admin_owner_only',
      "Only this customer's account owner can invite its first portal admin.",
    ],
    ['account_owner_missing', 'This customer has no account owner'],
    ['kyb_not_verified', 'Portal access needs an approved KYB verification.'],
  ])('words the %s refusal for a person', async (code, words) => {
    api.grantCustomerPortalAccess.mockRejectedValue(apiError(409, code));
    const out = await invite();
    expect(out.error).toContain(words);
    expect(out.error).not.toContain('internal wording');
    expect(out.savedCount).toBe(0);
  });

  it('puts a contact that is no longer on the customer (404) on the contact field', async () => {
    api.grantCustomerPortalAccess.mockRejectedValue(apiError(404, 'not_found'));
    const out = await invite();
    expect(out.errors.contactId).toContain('no longer on this customer');
  });

  it('refuses without customer.write and calls nothing', async () => {
    grants.live = new Map();
    const out = await invite();
    expect(out.error).toContain('Your roles do not include changing customers');
    expect(api.grantCustomerPortalAccess).not.toHaveBeenCalled();
    grants.live = new Map([['customer.write', 'all']]);
  });
});
