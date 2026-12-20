'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createPartyContact,
  getParty,
  removePartyContact,
  updateParty,
  updatePartyContact,
} from '@/lib/api-parties';
import { apiCodeOf, apiReasonOf } from '@/lib/api-code';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import {
  createCustomer,
  getCustomerDetail,
  grantCustomerPortalAccess,
  listCustomers,
  setRemindersOptOut,
  updateCustomer,
} from './api';
import { duplicateQueries, matchDuplicates, type DuplicateMatch } from './duplicate-check';
import type {
  ContactFormState,
  CustomerFormState,
  OptOutState,
  PortalInviteState,
  RemoveContactState,
} from './form-state';
import {
  CUSTOMER_FIELDS,
  derivedKind,
  parseContact,
  parseCreateCustomer,
  parseUpdateCustomer,
  readEmailRows,
  readPhoneRows,
  tidyCustomerValues,
  type ContactValues,
  type CustomerValues,
} from './forms';
import { isGuid } from './format';

/**
 * Server actions for the customer create and edit forms and the add-contact form. Each one asks
 * `requireStaffSession` first, checks `customer.write` (deny by default: the API still decides
 * every call), validates with the contracts' schemas, and words any refusal for a person. The
 * browser never sees the API URL or a token.
 */

const NO_WRITE =
  'Your roles do not include changing customers. Ask an administrator if you need to.';
const INCOMPLETE = 'This form is incomplete. Reload the page and try again.';
const IDENTITY_LOCKED =
  'This customer is verified, so its legal name, PAN, country and kind cannot be edited.';

/** The page's key is a UUID; anything else in the hidden field was tampered with or lost. */
const KEY = /^[A-Za-z0-9-]{8,64}$/;

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

function keyOf(form: FormData): string {
  const submitted = text(form, 'idempotencyKey');
  return KEY.test(submitted) ? submitted : randomUUID();
}

/**
 * The posted name of each customer field. `AddressFields name="address"` posts the line, city and
 * country under `address.`; the country is the customer's own (top-level in the body).
 */
const POSTED_AS: Partial<Record<keyof CustomerValues, string>> = {
  line: 'address.line',
  city: 'address.city',
  country: 'address.country',
};

function customerValues(form: FormData): CustomerValues {
  const raw: Partial<CustomerValues> = {};
  for (const field of CUSTOMER_FIELDS) raw[field] = text(form, POSTED_AS[field] ?? field);
  return tidyCustomerValues(raw);
}

/**
 * Looks for the same company already on file. Advisory: a search that fails (the API is down, or
 * the route is not there yet) finds nothing, so it can never stop a customer being created.
 */
async function findDuplicates(
  session: Awaited<ReturnType<typeof requireStaffSession>>,
  input: { legalName: string; panVatNo?: string | undefined },
  excludeId?: string,
): Promise<DuplicateMatch[]> {
  const queries = duplicateQueries(input.legalName, input.panVatNo);
  const settled = await Promise.allSettled(
    queries.map((q) => listCustomers(session, { q, limit: 20 })),
  );
  const candidates = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value.items : []));
  return matchDuplicates(input, candidates, excludeId !== undefined ? { excludeId } : {});
}

export async function createCustomerAction(
  _prev: CustomerFormState,
  form: FormData,
): Promise<CustomerFormState> {
  const session = await requireStaffSession('/customers/new');
  const key = keyOf(form);
  if (!hasGrant(await getGrants(session), 'customer.write')) {
    return { key, errors: {}, error: NO_WRITE };
  }

  // The first contact's numbers and emails: `PhoneListInput name="contactPhones"` and
  // `EmailListInput name="contactEmails"`.
  const parsed = parseCreateCustomer(
    customerValues(form),
    readPhoneRows(form, 'contactPhones'),
    readEmailRows(form, 'contactEmails'),
  );
  if (!parsed.ok) return { key, errors: parsed.errors };

  if (text(form, 'ackDuplicates') !== 'yes') {
    const duplicates = await findDuplicates(session, parsed.data);
    if (duplicates.length > 0) {
      return {
        key,
        errors: {},
        duplicates,
        checked: { legalName: parsed.data.legalName, panVatNo: parsed.data.panVatNo ?? '' },
      };
    }
  }

  // "Create anyway" carries the person's reason (F1-Q55); the API audits it with the matches.
  const reason = text(form, 'duplicateOverrideReason').trim();
  const body = reason !== '' ? { ...parsed.data, duplicateOverrideReason: reason } : parsed.data;

  let id: string;
  try {
    id = (await createCustomer(session, body, key)).id;
  } catch (err) {
    if (apiReasonOf(err) === 'duplicate_reason_required') {
      // A possible duplicate exists (the same name, or the same PAN/VAT number without spaces and
      // hyphens): show what the search finds (it may be nothing the search can see) and ask for the
      // reason. Nothing was created, so the next try is a new create.
      return {
        key: randomUUID(),
        errors: {},
        duplicates: await findDuplicates(session, parsed.data),
        checked: { legalName: parsed.data.legalName, panVatNo: parsed.data.panVatNo ?? '' },
        needsReason: true,
      };
    }
    const failure = failureOf(err);
    return {
      // A 4xx is a final answer, so the next try is a new create. After a timeout or 5xx the first
      // call may have landed: keep the key so it cannot create the customer twice.
      key: failure.definite ? randomUUID() : key,
      errors: {},
      error: failure.message,
    };
  }

  // The customer route derives company or foreign from the country; a sole proprietor is set on the
  // unified party while its version is still 1 (it was just created).
  if (parsed.kind !== derivedKind(parsed.data.country)) {
    try {
      await updateParty(session, id, { kind: parsed.kind, expectedVersion: 1 });
    } catch (err) {
      return {
        key: randomUUID(),
        errors: {},
        error: `The organization was created, but its kind could not be saved: ${failureOf(err).message}`,
      };
    }
  }

  revalidatePath('/customers');
  // `redirect` throws, so it stays outside the try block.
  redirect(`/customers/${encodeURIComponent(id)}?created=1`);
}

export async function updateCustomerAction(
  _prev: CustomerFormState,
  form: FormData,
): Promise<CustomerFormState> {
  const id = text(form, 'customerId');
  const key = randomUUID();
  if (!isGuid(id)) return { key, errors: {}, error: INCOMPLETE, reload: true };
  const session = await requireStaffSession(`/customers/${id}/edit`);
  if (!hasGrant(await getGrants(session), 'customer.write')) {
    return { key, errors: {}, error: NO_WRITE };
  }

  // The version the person was looking at. A different current version is the API's 409.
  const seen = Number(text(form, 'expectedVersion'));
  if (!Number.isInteger(seen) || seen < 1) {
    return { key, errors: {}, error: INCOMPLETE, reload: true };
  }

  let original;
  let party;
  try {
    [original, party] = await Promise.all([getCustomerDetail(session, id), getParty(session, id)]);
  } catch (err) {
    const failure = failureOf(err);
    return { key, errors: {}, error: failure.message };
  }

  // The unified party's version, for a kind change or a website clear on the party route.
  const partyVersion = versionOf(form, 'partyVersion');

  const values = customerValues(form);
  // A verified customer's country is a disabled control, which a browser leaves out of the post: it is the stored one.
  if (!form.has('address.country')) values.country = original.country;
  const parsed = parseUpdateCustomer(values, { ...original, version: seen }, party.kind);
  if (!parsed.ok) {
    return 'nothingChanged' in parsed
      ? { key, errors: {}, notice: 'Nothing changed, so there is nothing to save.' }
      : { key, errors: parsed.errors };
  }

  const countryChanged =
    parsed.data.country !== undefined && parsed.data.country !== original.country;
  if (
    original.verification?.approved === true &&
    (parsed.party?.kind !== undefined ||
      parsed.data.legalName !== undefined ||
      parsed.data.panVatNo !== undefined ||
      countryChanged)
  ) {
    return { key, errors: {}, error: IDENTITY_LOCKED };
  }

  const { expectedVersion: _expectedVersion, ...customerFields } = parsed.data;
  const hasCustomerChanges = Object.keys(customerFields).length > 0;
  try {
    if (!countryChanged && parsed.party !== undefined) {
      if (partyVersion === null) {
        return { key, errors: {}, error: INCOMPLETE, reload: true };
      }
      await updateParty(session, id, { ...parsed.party, expectedVersion: partyVersion });
    }
    if (hasCustomerChanges) {
      await updateCustomer(session, id, parsed.data);
    }
    if (countryChanged && parsed.party !== undefined) {
      // The country change moved the party version (and set the derived kind): read it fresh, then
      // apply the chosen kind or a website clear.
      const fresh = await getParty(session, id);
      await updateParty(session, id, { ...parsed.party, expectedVersion: fresh.version });
    }
  } catch (err) {
    const failure = failureOf(err);
    return {
      key,
      errors: {},
      error:
        // Only a plain version conflict reads as "someone else changed it"; a 409 that names its
        // cause (a duplicate PAN/VAT number) keeps its own sentence.
        failure.status === 409 && failure.reload
          ? 'Someone else changed this customer after you opened it. Reload to see their changes, then make your edit again.'
          : failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }

  revalidatePath('/customers');
  revalidatePath(`/customers/${id}`);
  redirect(`/customers/${encodeURIComponent(id)}?saved=1`);
}

export async function addContactAction(
  prev: ContactFormState,
  form: FormData,
): Promise<ContactFormState> {
  const customerId = text(form, 'customerId');
  const key = keyOf(form);
  const same = { savedCount: prev.savedCount };
  if (!isGuid(customerId)) return { key, errors: {}, error: INCOMPLETE, ...same };
  const session = await requireStaffSession(`/customers/${customerId}`);
  if (!hasGrant(await getGrants(session), 'customer.write')) {
    return { key, errors: {}, error: NO_WRITE, ...same };
  }

  const values: ContactValues = {
    fullName: text(form, 'fullName'),
    title: text(form, 'title'),
    country: text(form, 'country'),
    isPrimary: text(form, 'isPrimary') === 'on',
    receivesBilling: text(form, 'receivesBilling') === 'on',
  };
  const parsed = parseContact(
    values,
    readPhoneRows(form, 'phones'),
    readEmailRows(form, 'emails'),
    {
      requireEmail: text(form, 'requireEmail') === 'yes',
    },
  );
  if (!parsed.ok) return { key, errors: parsed.errors, ...same };

  let created: Awaited<ReturnType<typeof createPartyContact>>;
  try {
    created = await createPartyContact(session, customerId, parsed.data);
  } catch (err) {
    const failure = failureOf(err);
    const code = apiCodeOf(err);
    const next = failure.definite ? randomUUID() : key;
    if (code === 'primary_contact_exists') {
      // Someone made a main contact after this page loaded: reload the page data so the checkbox
      // shows as taken, and say so in a toast. What was typed stays.
      revalidatePath(`/customers/${customerId}`);
      return {
        key: next,
        errors: {},
        primaryTaken: 'This customer already has a main contact. Untick it and save again.',
        ...same,
      };
    }
    return { key: next, errors: {}, error: failure.message, ...same };
  }

  revalidatePath(`/customers/${customerId}`);
  return {
    key: randomUUID(),
    errors: {},
    saved: `${parsed.data.fullName} was added.`,
    contactId: created.id,
    savedCount: prev.savedCount + 1,
  };
}

const CONTACT_REMOVED = 'This contact was removed. Reload the page.';
const KEEP_PRIMARY = 'Choose another primary contact first.';
const LAST_CONTACT =
  'A customer needs at least one contact; add another contact before removing this one.';
const CONTACT_CHANGED = 'Someone changed this contact. Reload the page and try again.';
const OPT_OUT_REASON = 'Say why reminders should stop.';

/** The row version a form carries in its hidden field; null when it is missing or not a positive integer. */
function versionOf(form: FormData, name = 'expectedVersion'): number | null {
  const raw = text(form, name);
  return /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : null;
}

/**
 * Edit one contact (C31, `PATCH /v1/parties/:id/contacts/:contactId`). The same fields and checks as adding one.
 * Only a tick on "Make this the main contact" is sent: the main contact's own box is locked, and leaving another
 * contact's box empty changes nothing. A blank job title keeps the stored value; an emptied email list clears it.
 */
export async function updateContactAction(
  prev: ContactFormState,
  form: FormData,
): Promise<ContactFormState> {
  const customerId = text(form, 'customerId');
  const contactId = text(form, 'contactId');
  const expectedVersion = versionOf(form);
  const key = prev.key;
  const same = { savedCount: prev.savedCount };
  if (!isGuid(customerId) || !isGuid(contactId) || expectedVersion === null) {
    return { key, errors: {}, error: INCOMPLETE, ...same };
  }
  const session = await requireStaffSession(`/customers/${customerId}`);
  if (!hasGrant(await getGrants(session), 'customer.write')) {
    return { key, errors: {}, error: NO_WRITE, ...same };
  }

  const values: ContactValues = {
    fullName: text(form, 'fullName'),
    title: text(form, 'title'),
    country: text(form, 'country'),
    isPrimary: text(form, 'isPrimary') === 'on',
    receivesBilling: text(form, 'receivesBilling') === 'on',
  };
  const parsed = parseContact(
    values,
    readPhoneRows(form, 'phones'),
    readEmailRows(form, 'emails'),
    {
      requireEmail: text(form, 'requireEmail') === 'yes',
    },
  );
  if (!parsed.ok) return { key, errors: parsed.errors, ...same };
  const { fullName, title, country, phones, emails, isPrimary, receivesBilling } = parsed.data;

  try {
    await updatePartyContact(session, customerId, contactId, {
      fullName,
      ...(title !== undefined ? { title } : {}),
      country,
      phones,
      ...(emails !== undefined ? { emails } : {}),
      receivesBilling,
      ...(isPrimary ? { isPrimary: true } : {}),
      expectedVersion,
    });
  } catch (err) {
    const code = apiCodeOf(err);
    if (code === 'contact_removed') return { key, errors: {}, error: CONTACT_REMOVED, ...same };
    if (code === 'last_primary_contact') return { key, errors: {}, error: KEEP_PRIMARY, ...same };
    if (code === 'primary_contact_exists') {
      revalidatePath(`/customers/${customerId}`);
      return {
        key,
        errors: {},
        primaryTaken: 'This customer already has a main contact. Untick it and save again.',
        ...same,
      };
    }
    if (code === 'conflict') return { key, errors: {}, error: CONTACT_CHANGED, ...same };
    return { key, errors: {}, error: failureOf(err).message, ...same };
  }

  revalidatePath(`/customers/${customerId}`);
  return {
    key,
    errors: {},
    saved: `${parsed.data.fullName} was saved.`,
    contactId,
    savedCount: prev.savedCount + 1,
  };
}

/** Remove one contact (C31, `DELETE /v1/parties/:id/contacts/:contactId`). Its row stays for old records. */
export async function removeContactAction(
  _prev: RemoveContactState,
  form: FormData,
): Promise<RemoveContactState> {
  const customerId = text(form, 'customerId');
  const contactId = text(form, 'contactId');
  const expectedVersion = versionOf(form);
  if (!isGuid(customerId) || !isGuid(contactId) || expectedVersion === null) {
    return { error: INCOMPLETE };
  }
  const session = await requireStaffSession(`/customers/${customerId}`);
  if (!hasGrant(await getGrants(session), 'customer.write')) return { error: NO_WRITE };

  try {
    await removePartyContact(session, customerId, contactId, expectedVersion);
  } catch (err) {
    const code = apiCodeOf(err);
    if (code === 'last_primary_contact') return { error: KEEP_PRIMARY };
    if (code === 'last_contact') return { error: LAST_CONTACT };
    // Already gone: someone removed it first, which is what this person wanted.
    if (code !== 'contact_removed') {
      return { error: code === 'conflict' ? CONTACT_CHANGED : failureOf(err).message };
    }
  }
  revalidatePath(`/customers/${customerId}`);
  return { done: true };
}

/**
 * Stop or restart automatic payment reminders for a customer (C31, `PUT /v1/customers/:id/reminders-opt-out`).
 * Stopping needs a reason, checked here before any call; the API decides who may (Finance grants).
 */
export async function setRemindersOptOutAction(
  _prev: OptOutState,
  form: FormData,
): Promise<OptOutState> {
  const customerId = text(form, 'customerId');
  const expectedVersion = versionOf(form);
  const optOut = text(form, 'optOut') === 'on';
  const reason = text(form, 'reason').trim();
  if (!isGuid(customerId) || expectedVersion === null) return { error: INCOMPLETE };
  if (optOut && reason === '') return { errors: { reason: OPT_OUT_REASON } };
  if (reason.length > 500) {
    return { errors: { reason: 'Keep the reason under 500 characters.' } };
  }
  const session = await requireStaffSession(`/customers/${customerId}`);

  try {
    await setRemindersOptOut(
      session,
      customerId,
      optOut ? { optOut, reason, expectedVersion } : { optOut, expectedVersion },
    );
  } catch (err) {
    const code = apiCodeOf(err);
    if (code === 'opt_out_reason_required') return { errors: { reason: OPT_OUT_REASON } };
    if (code === 'conflict') {
      return { error: 'Someone changed this customer. Reload the page and try again.' };
    }
    const failure = failureOf(err);
    if (failure.status === 403) {
      return { error: 'Your roles do not let you change reminders for this customer.' };
    }
    return { error: failure.message };
  }
  revalidatePath(`/customers/${customerId}`);
  return {
    saved: optOut
      ? 'Automatic reminders are off for this customer.'
      : 'Automatic reminders are on for this customer.',
  };
}

/** What a refused invite says, by the API's code (F1-Q31 and the K8 grant rules). */
const PORTAL_REFUSAL: Record<string, string> = {
  first_admin_owner_only: "Only this customer's account owner can invite its first portal admin.",
  account_owner_missing:
    'This customer has no account owner, and only the account owner can invite its first portal admin.',
  kyb_not_verified:
    "Portal access needs an approved KYB verification. Finish this customer's verification first.",
  customer_merged:
    'This customer was merged into another. Invite from the customer it was merged into.',
};

/**
 * Invite one of the customer's existing contacts as a portal admin (`POST /v1/customers/:id/portal-access`).
 * The form offers only existing contacts; the API decides who may invite (the account owner for the first admin).
 */
export async function invitePortalAdminAction(
  prev: PortalInviteState,
  form: FormData,
): Promise<PortalInviteState> {
  const customerId = text(form, 'customerId');
  const key = keyOf(form);
  const same = { savedCount: prev.savedCount };
  if (!isGuid(customerId)) return { key, errors: {}, error: INCOMPLETE, ...same };
  const session = await requireStaffSession(`/customers/${customerId}`);
  if (!hasGrant(await getGrants(session), 'customer.write')) {
    return { key, errors: {}, error: NO_WRITE, ...same };
  }
  const contactId = text(form, 'contactId');
  if (!isGuid(contactId)) {
    return { key, errors: { contactId: 'Choose which contact gets portal access.' }, ...same };
  }

  let email: string;
  let inviteSent: boolean;
  try {
    ({ email, inviteSent } = await grantCustomerPortalAccess(session, customerId, contactId, key));
  } catch (err) {
    const failure = failureOf(err);
    const next = failure.definite ? randomUUID() : key;
    const code = apiCodeOf(err);
    const known = code === undefined ? undefined : PORTAL_REFUSAL[code];
    if (known !== undefined) {
      revalidatePath(`/customers/${customerId}`);
      return { key: next, errors: {}, error: known, ...same };
    }
    if (failure.status === 404) {
      revalidatePath(`/customers/${customerId}`);
      return {
        key: next,
        errors: { contactId: 'This contact is no longer on this customer. Choose another one.' },
        ...same,
      };
    }
    return { key: next, errors: {}, error: failure.message, ...same };
  }

  revalidatePath(`/customers/${customerId}`);
  return {
    key: randomUUID(),
    errors: {},
    saved: inviteSent
      ? `Portal access granted. An invitation was sent to ${email}.`
      : `Portal access granted to ${email}. No invitation email was sent.`,
    savedCount: prev.savedCount + 1,
  };
}
