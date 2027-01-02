// @vitest-environment jsdom
// BOS-UI-002 on New lead: the Company and Contact person fields are search-and-create comboboxes. Real LeadForm,
// real Combobox, fake data sources (the page passes the BFF routes). What matters: Create "<text>" is always last and
// is the default, so Enter or saving without picking keeps today's free-text lead; picking a customer links it and
// fills its country; a lead in "Already a lead" only navigates; the contact field searches the linked customer's
// contacts and is a plain input without one.
import type { LeadDuplicateMatch } from '@bos/contracts';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { LeadContactOption } from '@/app/(app)/leads/_lib/customer-contacts';
import { choose, click, fill, mountForm, settle } from '@/test/form-interactions';

import { parseLead } from './forms';
import { LeadForm } from './lead-form';
import { CONTINUE_NEW_LEAD } from './lead-party-fields';
import type { FormAction } from './types';

const CUSTOMER = '66666666-6666-4666-8666-666666666666';
const LEAD = '55555555-5555-4555-8555-555555555555';
const OTHER_LEAD = '55555555-5555-4555-8555-555555555556';
const ASHA = '77777777-7777-4777-8777-777777777777';
const BINOD = '88888888-8888-4888-8888-888888888888';
const MATCHES: LeadDuplicateMatch[] = [
  {
    kind: 'lead',
    id: LEAD,
    label: 'Himalayan Traders (LD-2083/84-00001)',
    title: 'Warehouse racks',
    stage: 'new',
    matchedOn: ['company'],
  },
  {
    kind: 'customer',
    id: CUSTOMER,
    label: 'Himalayan Traders Pvt. Ltd.',
    country: 'IN',
    number: 'CUS-0001',
    pan: '301234567',
    matchedOn: ['company'],
  },
];
const CONTACTS: LeadContactOption[] = [
  { id: ASHA, name: 'Asha Rai', detail: 'asha@himalayan.example' },
  { id: BINOD, name: 'Binod Karki', detail: null },
];

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  document.body.innerHTML = '';
});

async function mountLead(
  opts: {
    matches?: LeadDuplicateMatch[];
    contacts?: LeadContactOption[];
    /** Type a title, a source and an email first (the default); false leaves the form untouched. */
    typed?: boolean;
    /** What a New Lead link would hand the form. */
    initialCompany?:
      | {
          name: string;
          customer?: { id: string; country?: 'NP' | 'IN' | 'US' | null } | undefined;
        }
      | undefined;
  } = {},
) {
  const action = vi.fn<FormAction>().mockResolvedValue({ values: {}, fieldErrors: {} });
  const search = vi.fn(() => Promise.resolve(opts.matches ?? MATCHES));
  const loadContacts = vi.fn(() => Promise.resolve(opts.contacts ?? CONTACTS));
  const onOpenLead = vi.fn();
  const mounted = await mountForm(
    <LeadForm
      action={action}
      sources={[{ label: 'Referral', value: 'referral' }]}
      owners={[]}
      enabledCurrencies={['NPR']}
      idempotencyKey="44444444-4444-4444-8444-444444444444"
      initialCompany={opts.initialCompany}
      companySearch={search}
      companySearchDelayMs={0}
      loadContacts={loadContacts}
      onOpenLead={onOpenLead}
    />,
  );
  const { container } = mounted;
  if (opts.typed !== false) {
    await fill(container.querySelector('[name="title"]'), 'Racks');
    await choose(container, 'source', 'Referral');
    await fill(container.querySelector('[name="email"]'), 'buyer@himalayan.example');
  }
  const company = () => container.querySelector<HTMLInputElement>('input[name="companyName"]')!;
  const contact = () => container.querySelector<HTMLInputElement>('input[name="contactName"]')!;
  const settleSearch = async () => {
    await settle();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const options = () =>
    Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.textContent?.trim());
  const activeOption = (input: HTMLInputElement) => {
    const id = input.getAttribute('aria-activedescendant');
    return id ? document.getElementById(id)?.textContent?.trim() : null;
  };
  const posted = async () => {
    await click(container.querySelector('button[type="submit"]'));
    return action.mock.calls.at(-1)![1];
  };
  const key = (target: Element, name: string) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
      );
      return Promise.resolve();
    });
  return {
    ...mounted,
    action,
    search,
    loadContacts,
    onOpenLead,
    company,
    contact,
    settleSearch,
    options,
    activeOption,
    posted,
    key,
  };
}

it('lists customers, then "Already a lead" with title and stage, then Continue last and highlighted', async () => {
  const t = await mountLead();
  await fill(t.company(), 'Himalayan');
  await t.settleSearch();
  expect(t.search).toHaveBeenCalledWith('Himalayan', expect.anything());
  const rows = t.options();
  expect(rows).toHaveLength(3);
  expect(rows[0]).toEqual(
    expect.stringContaining('Himalayan Traders Pvt. Ltd.PAN 301234567 · CUS-0001 · India'),
  );
  expect(rows[1]).toContain('Warehouse racks');
  expect(rows[1]).toContain('New');
  expect(rows[1]).toContain('Himalayan Traders (LD-2083/84-00001)');
  expect(rows[2]).toBe(CONTINUE_NEW_LEAD);
  const headings = Array.from(document.querySelectorAll('[role="listbox"] [role="group"]')).map(
    (g) => g.firstElementChild?.textContent?.trim(),
  );
  // The Continue row sits outside both groups, under no heading.
  expect(headings).toEqual(['Customers', 'Already a lead']);
  expect(t.activeOption(t.company())).toBe(CONTINUE_NEW_LEAD);
  await t.unmount();
});

it('keeps the typed text as a new company on Enter, links nothing and never submits the form', async () => {
  const t = await mountLead();
  await fill(t.company(), 'Himalayan');
  await t.settleSearch();
  await t.key(t.company(), 'Enter');
  expect(t.action).not.toHaveBeenCalled();
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  expect(t.company().value).toBe('Himalayan');
  await fill(t.contact(), 'Sunita Shrestha');
  const data = await t.posted();
  expect(data.get('companyName')).toBe('Himalayan');
  expect(data.has('customerId')).toBe(false);
  expect(parseLead(data)).toMatchObject({ ok: true, data: { companyName: 'Himalayan' } });
  await t.unmount();
});

it('saves a typed company with no pick at all, exactly as a plain input did', async () => {
  const t = await mountLead();
  await fill(t.company(), 'Brand New Traders');
  await fill(t.contact(), 'Sunita Shrestha');
  const data = await t.posted();
  expect(t.action).toHaveBeenCalledTimes(1);
  expect(data.get('companyName')).toBe('Brand New Traders');
  expect(data.has('customerId')).toBe(false);
  await t.unmount();
});

it('offers Continue with a new Lead even when a customer has exactly the typed name', async () => {
  const t = await mountLead({
    matches: [{ kind: 'customer', id: CUSTOMER, label: 'Himalayan', matchedOn: ['company'] }],
  });
  await fill(t.company(), 'Himalayan');
  await t.settleSearch();
  expect(t.options()).toEqual([expect.stringContaining('Himalayan'), CONTINUE_NEW_LEAD]);
  await t.unmount();
});

it('offers Create "<text>" when there are no duplicates', async () => {
  const t = await mountLead({ matches: [] });
  await fill(t.company(), 'Brand New Co');
  await t.settleSearch();
  expect(t.options()).toEqual(['Create "Brand New Co"']);
  await t.unmount();
});

it('links a picked customer, fills its name and country, and posts the link', async () => {
  const t = await mountLead();
  await fill(t.company(), 'Himal');
  await t.settleSearch();
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
    o.textContent?.includes('Pvt. Ltd.'),
  );
  await click(option ?? null);
  expect(t.company().value).toBe('Himalayan Traders Pvt. Ltd.');
  await fill(t.contact(), 'Sunita Shrestha');
  const data = await t.posted();
  expect(data.get('customerId')).toBe(CUSTOMER);
  expect(data.get('address.country')).toBe('IN');
  expect(parseLead(data)).toMatchObject({
    ok: true,
    data: { companyName: 'Himalayan Traders Pvt. Ltd.', customerId: CUSTOMER, country: 'IN' },
  });
  await t.unmount();
});

it('unlinks the customer when the text is edited or cleared', async () => {
  const t = await mountLead();
  await fill(t.company(), 'Himal');
  await t.settleSearch();
  await click(document.querySelector<HTMLElement>('[role="option"]'));
  expect(t.company().closest('form')!.querySelector('input[name="customerId"]')).not.toBeNull();
  await fill(t.company(), 'Himalayan Traders Pvt. Ltd. Pokhara');
  expect(t.company().closest('form')!.querySelector('input[name="customerId"]')).toBeNull();

  await fill(t.company(), 'Himal');
  await t.settleSearch();
  await click(document.querySelector<HTMLElement>('[role="option"]'));
  expect(t.company().closest('form')!.querySelector('input[name="customerId"]')).not.toBeNull();
  await fill(t.company(), '');
  expect(t.company().closest('form')!.querySelector('input[name="customerId"]')).toBeNull();
  await t.unmount();
});

it.each(['direct', 'search'])(
  'clears a picked contact when changing company via %s selection',
  async (mode) => {
    const OTHER_CUSTOMER = '66666666-6666-4666-8666-666666666667';
    const t = await mountLead({
      matches: [
        ...MATCHES,
        {
          kind: 'customer',
          id: OTHER_CUSTOMER,
          label: 'Annapurna Fittings Ltd.',
          country: 'NP',
          number: 'CUS-0002',
          matchedOn: ['company'],
        },
      ],
    });
    await linkCustomer(t);
    await fill(t.contact(), 'Asha');
    await click(document.querySelector<HTMLElement>('[role="option"]'));
    const form = t.contact().closest('form')!;
    expect(form.querySelector<HTMLInputElement>('input[name="contactId"]')?.value).toBe(ASHA);

    await click(t.company());
    if (mode === 'search') {
      await fill(t.company(), 'Annapurna');
      await t.settleSearch();
    }
    const other = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
      o.textContent?.includes('Annapurna Fittings'),
    );
    await click(other ?? null);
    await t.settleSearch();
    expect(t.company().value).toBe('Annapurna Fittings Ltd.');
    expect(form.querySelector<HTMLInputElement>('input[name="customerId"]')?.value).toBe(
      OTHER_CUSTOMER,
    );
    expect(form.querySelector('input[name="contactId"]')).toBeNull();
    expect(t.contact().value).toBe('');
    await fill(t.contact(), 'New contact');
    const data = await t.posted();
    expect(data.get('customerId')).toBe(OTHER_CUSTOMER);
    expect(data.get('contactName')).toBe('New contact');
    expect(data.has('contactId')).toBe(false);
    await t.unmount();
  },
);

it('opens a lead from "Already a lead" without filling or linking anything', async () => {
  const t = await mountLead({ typed: false });
  await fill(t.company(), 'Himal');
  await t.settleSearch();
  const lead = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
    o.textContent?.includes('LD-2083/84-00001'),
  );
  await click(lead ?? null);
  expect(t.onOpenLead).toHaveBeenCalledWith(LEAD);
  expect(t.company().value).toBe('Himal');
  expect(t.company().closest('form')!.querySelector('input[name="customerId"]')).toBeNull();
  await t.unmount();
});

it('makes Contact person a plain input until a customer is linked', async () => {
  const t = await mountLead();
  expect(t.contact().getAttribute('role')).toBeNull();
  await fill(t.company(), 'Brand New Traders');
  expect(t.contact().getAttribute('role')).toBeNull();
  expect(t.loadContacts).not.toHaveBeenCalled();
  await t.unmount();
});

async function linkCustomer(t: Awaited<ReturnType<typeof mountLead>>) {
  await fill(t.company(), 'Himal');
  await t.settleSearch();
  const customer = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
    o.textContent?.includes('Pvt. Ltd.'),
  );
  await click(customer ?? null);
  await t.settleSearch();
}

it("searches the linked customer's contacts, with Create last, and posts the picked one", async () => {
  const t = await mountLead();
  await linkCustomer(t);
  expect(t.loadContacts).toHaveBeenCalledWith(CUSTOMER, expect.anything());
  expect(t.contact().getAttribute('role')).toBe('combobox');
  await fill(t.contact(), 'Bin');
  expect(t.options()).toEqual([expect.stringContaining('Binod Karki'), 'Create "Bin"']);
  await click(document.querySelector<HTMLElement>('[role="option"]'));
  expect(t.contact().value).toBe('Binod Karki');
  const data = await t.posted();
  expect(data.get('contactId')).toBe(BINOD);
  expect(parseLead(data)).toMatchObject({
    ok: true,
    data: { customerId: CUSTOMER, contactId: BINOD, contactName: 'Binod Karki' },
  });
  await t.unmount();
});

it('keeps a new contact name on Enter with the customer linked, posting no contact link', async () => {
  const t = await mountLead();
  await linkCustomer(t);
  await fill(t.contact(), 'Sunita Shrestha');
  expect(t.activeOption(t.contact())).toBe('Create "Sunita Shrestha"');
  await t.key(t.contact(), 'Enter');
  expect(t.action).not.toHaveBeenCalled();
  const data = await t.posted();
  expect(data.get('contactName')).toBe('Sunita Shrestha');
  expect(data.get('customerId')).toBe(CUSTOMER);
  expect(data.has('contactId')).toBe(false);
  await t.unmount();
});

it('drops the contact link with the customer link', async () => {
  const t = await mountLead();
  await linkCustomer(t);
  await fill(t.contact(), 'Asha');
  await click(document.querySelector<HTMLElement>('[role="option"]'));
  expect(t.contact().closest('form')!.querySelector('input[name="contactId"]')).not.toBeNull();
  await fill(t.company(), 'Something else');
  const form = t.contact().closest('form')!;
  expect(form.querySelector('input[name="contactId"]')).toBeNull();
  expect(form.querySelector('input[name="customerId"]')).toBeNull();
  expect(t.contact().getAttribute('role')).toBeNull();
  expect(t.contact().value).toBe('');
  await t.unmount();
});

it('keeps a manually typed contact when editing a linked company', async () => {
  const t = await mountLead();
  await linkCustomer(t);
  await fill(t.contact(), 'Typed contact');
  await fill(t.company(), 'Different company');
  expect(t.contact().value).toBe('Typed contact');
  await t.unmount();
});

it('stays usable when the search or the contacts list fails: only Create is offered', async () => {
  const t = await mountLead();
  t.search.mockRejectedValue(new Error('down'));
  await fill(t.company(), 'Himalayan');
  await t.settleSearch();
  expect(t.options()).toEqual(['Create "Himalayan"']);
  await t.unmount();
});

it('drops the contact link when Create "<text>" is chosen on a linked contact field', async () => {
  const t = await mountLead();
  await linkCustomer(t);
  await fill(t.contact(), 'Asha');
  await click(document.querySelector<HTMLElement>('[role="option"]'));
  const form = t.contact().closest('form')!;
  expect(form.querySelector('input[name="contactId"]')).not.toBeNull();
  await click(t.contact());
  await fill(t.contact(), 'Asha Rai');
  const create = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
    o.textContent?.startsWith('Create'),
  );
  await click(create ?? null);
  expect(form.querySelector('input[name="contactId"]')).toBeNull();
  expect(form.querySelector('input[name="customerId"]')).not.toBeNull();
  await t.unmount();
});

it('continues with a new Lead preserving typed inputs, the chosen customer and its contact', async () => {
  const t = await mountLead();
  await linkCustomer(t);
  await fill(t.contact(), 'Asha');
  await click(document.querySelector<HTMLElement>('[role="option"]'));
  const form = t.contact().closest('form')!;
  expect(form.querySelector('input[name="contactId"]')).not.toBeNull();

  await click(t.company());
  const continueNew = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (o) => o.textContent?.trim() === CONTINUE_NEW_LEAD,
  );
  expect(continueNew).not.toBeUndefined();
  await click(continueNew ?? null);
  expect(form.querySelector<HTMLInputElement>('input[name="customerId"]')?.value).toBe(CUSTOMER);
  expect(form.querySelector<HTMLInputElement>('input[name="contactId"]')?.value).toBe(ASHA);
  expect(t.company().value).toBe('Himalayan Traders Pvt. Ltd.');

  const data = await t.posted();
  expect(data.get('title')).toBe('Racks');
  expect(data.get('email')).toBe('buyer@himalayan.example');
  expect(data.get('companyName')).toBe('Himalayan Traders Pvt. Ltd.');
  expect(data.get('customerId')).toBe(CUSTOMER);
  expect(data.get('contactId')).toBe(ASHA);
  expect(t.onOpenLead).not.toHaveBeenCalled();
  await t.unmount();
});

it('asks to discard typed data before opening a picked lead, and opens it on confirm', async () => {
  const t = await mountLead();
  await fill(t.company(), 'Himal');
  await t.settleSearch();
  const lead = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
      o.textContent?.includes('LD-2083/84-00001'),
    ) ?? null;
  // The helper already typed a title and an email, so the form holds typed data.
  await click(lead());
  expect(t.onOpenLead).not.toHaveBeenCalled();
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain('Leave this form?');
  const keep = Array.from(dialog!.querySelectorAll('button')).find(
    (b) => b.textContent === 'Keep editing',
  );
  await click(keep ?? null);
  expect(t.onOpenLead).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  await fill(t.company(), 'Himal2');
  await t.settleSearch();
  await click(lead());
  const confirm = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
    (b) => b.textContent === 'Discard and open lead',
  );
  await click(confirm ?? null);
  expect(t.onOpenLead).toHaveBeenCalledWith(LEAD);
  await t.unmount();
});

it('prefills a linked customer with its name, country and link, and a blank title and contact', async () => {
  const t = await mountLead({
    typed: false,
    initialCompany: {
      name: 'Himalayan Traders Pvt. Ltd.',
      customer: { id: CUSTOMER, country: 'IN' },
    },
  });
  await t.settleSearch();
  const form = t.company().closest('form')!;
  expect(t.company().value).toBe('Himalayan Traders Pvt. Ltd.');
  expect(form.querySelector<HTMLInputElement>('input[name="customerId"]')?.value).toBe(CUSTOMER);
  expect(form.querySelector('input[name="contactId"]')).toBeNull();
  expect(t.container.querySelector<HTMLInputElement>('input[name="title"]')?.value).toBe('');
  expect(form.querySelector<HTMLInputElement>('input[name="address.country"]')?.value).toBe('IN');
  expect(t.loadContacts).toHaveBeenCalledWith(CUSTOMER, expect.anything());
  expect(t.contact().getAttribute('role')).toBe('combobox');

  await fill(t.container.querySelector('[name="title"]'), 'Project Two');
  await choose(t.container, 'source', 'Referral');
  await fill(t.contact(), 'Sunita Shrestha');
  await fill(t.container.querySelector('[name="email"]'), 'two@himalayan.example');
  const data = await t.posted();
  expect(data.get('companyName')).toBe('Himalayan Traders Pvt. Ltd.');
  expect(data.get('customerId')).toBe(CUSTOMER);
  expect(data.get('address.country')).toBe('IN');
  expect(data.has('contactId')).toBe(false);
  await t.unmount();
});

it('prefills a free-text company without inventing a customer link', async () => {
  const t = await mountLead({
    typed: false,
    initialCompany: { name: 'Free Text Traders' },
  });
  const form = t.company().closest('form')!;
  expect(t.company().value).toBe('Free Text Traders');
  expect(form.querySelector('input[name="customerId"]')).toBeNull();
  expect(t.contact().getAttribute('role')).toBeNull();
  expect(t.loadContacts).not.toHaveBeenCalled();

  await fill(t.container.querySelector('[name="title"]'), 'Free Text Project');
  await choose(t.container, 'source', 'Referral');
  await fill(t.contact(), 'Sunita Shrestha');
  await fill(t.container.querySelector('[name="email"]'), 'sunita@free.example');
  const data = await t.posted();
  expect(data.get('companyName')).toBe('Free Text Traders');
  expect(data.has('customerId')).toBe(false);
  await t.unmount();
});

it('shows two distinct leads for the same customer with their titles and stages, each opening its own lead', async () => {
  const matches: LeadDuplicateMatch[] = [
    {
      kind: 'customer',
      id: CUSTOMER,
      label: 'Himalayan Traders Pvt. Ltd.',
      country: 'IN',
      number: 'CUS-0001',
      matchedOn: ['company'],
    },
    {
      kind: 'lead',
      id: LEAD,
      label: 'Himalayan Traders (LD-2083/84-00001)',
      title: 'Project One',
      stage: 'new',
      matchedOn: ['company'],
    },
    {
      kind: 'lead',
      id: OTHER_LEAD,
      label: 'Himalayan Traders (LD-2083/84-00002)',
      title: 'Project Two',
      stage: 'qualified',
      matchedOn: ['company'],
    },
  ];
  const t = await mountLead({
    matches,
    typed: false,
    initialCompany: {
      name: 'Himalayan Traders Pvt. Ltd.',
      customer: { id: CUSTOMER, country: 'IN' },
    },
  });
  await t.settleSearch();
  await click(t.company());
  const option = (title: string) =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
      o.textContent?.includes(title),
    ) ?? null;
  const one = option('Project One');
  const two = option('Project Two');
  expect(one?.textContent).toContain('New');
  expect(two?.textContent).toContain('Qualified');
  expect(one).not.toBe(two);

  await click(two);
  expect(t.onOpenLead).toHaveBeenLastCalledWith(OTHER_LEAD);
  await click(t.company());
  await click(option('Project One'));
  expect(t.onOpenLead).toHaveBeenLastCalledWith(LEAD);
  await t.unmount();
});
