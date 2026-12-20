import { randomInt } from 'node:crypto';

import { expect, type Page } from '@playwright/test';

import { chooseOption, selectByName } from './select';

/** A fresh 9-digit Nepal PAN/VAT number; R-1 allows one party per number in a tenant. */
export function uniquePan(): string {
  return String(randomInt(100_000_000, 1_000_000_000));
}

export type PartyRoleChoice = 'customer' | 'vendor' | 'partner';

const ROLE_LABEL: Record<PartyRoleChoice, string> = {
  customer: 'Customer',
  vendor: 'Vendor',
  partner: 'Partner',
};

export interface CreatePartyInput {
  legalName: string;
  roles: readonly PartyRoleChoice[];
  contactName: string;
  email?: string;
  phone?: string;
  panVatNo?: string;
  addressLine?: string;
  addressCity?: string;
  website?: string;
  industry?: string;
  kind?: 'company' | 'proprietor' | 'foreign';
  vatRegistered?: boolean;
}

/**
 * Creates one party through `/parties/new` as the signed-in writer and returns its id. Optional details are
 * filled only when given, so a caller can create an Incomplete party (no address, PAN or contact channel) on purpose.
 */
export async function createPartyViaUi(page: Page, input: CreatePartyInput): Promise<string> {
  await page.goto('/parties/new');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Legal name', { exact: true }).fill(input.legalName);
  for (const role of input.roles) {
    await page.getByRole('checkbox', { name: ROLE_LABEL[role], exact: true }).check();
  }
  if (input.website !== undefined) {
    await page.getByLabel('Website', { exact: true }).fill(input.website);
  }
  if (input.panVatNo !== undefined) {
    await page.getByLabel('PAN/VAT', { exact: true }).fill(input.panVatNo);
  }
  if (input.industry !== undefined) {
    await page.getByLabel('Industry', { exact: true }).fill(input.industry);
  }
  if (input.kind !== undefined) {
    await chooseOption(selectByName(page, 'kind'), input.kind);
  }
  if (input.vatRegistered === true) {
    await page.getByRole('checkbox', { name: 'VAT registered', exact: true }).check();
  }
  if (input.addressLine !== undefined) {
    await page.getByLabel('Address', { exact: true }).fill(input.addressLine);
  }
  if (input.addressCity !== undefined) {
    await page.getByLabel('City', { exact: true }).fill(input.addressCity);
  }
  await page.getByLabel('Full name', { exact: true }).fill(input.contactName);
  if (input.email !== undefined) {
    await page.getByLabel('Email 1 address', { exact: true }).fill(input.email);
  }
  if (input.phone !== undefined) {
    const phone = page.getByLabel('Phone 1 number', { exact: true });
    await phone.click();
    await page.keyboard.type(input.phone);
    await expect(page.locator('input[name="contactPhones.0.number"]')).toHaveValue(input.phone);
  }
  await page.getByRole('button', { name: 'Create party', exact: true }).click();
  await page.waitForURL(/\/parties\/[0-9a-f-]{36}\?created=1$/);
  const id = /\/parties\/([0-9a-f-]{36})(?:[/?#]|$)/i.exec(page.url())?.[1];
  if (id === undefined) throw new Error(`No party id in ${page.url()}`);
  return id;
}

/** Opens a party's canonical detail page and waits for its title. */
export async function openParty(page: Page, id: string, legalName: string): Promise<void> {
  await page.goto(`/parties/${encodeURIComponent(id)}`);
  await expect(page.getByRole('heading', { level: 1, name: legalName })).toBeVisible();
}

/** The Panel (Card as section) named by its h2 title, such as "Organization", "Roles" or "Contacts". */
export function panelByTitle(page: Page, title: string) {
  return page.locator('section').filter({
    has: page.getByRole('heading', { level: 2, name: title, exact: true }),
  });
}
