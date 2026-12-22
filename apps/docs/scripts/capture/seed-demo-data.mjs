import { launchBrowser, loginDevAccount, settlePage } from './capture-lib.mjs';

const VIEWPORT = { width: 1280, height: 800 };

function parseArgs(argv) {
  const opts = {
    baseUrl: 'https://app.localhost',
    headed: false,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--base-url' && argv[i + 1]) {
      opts.baseUrl = argv[++i];
    } else if (arg.startsWith('--base-url=')) {
      opts.baseUrl = arg.slice('--base-url='.length);
    } else if (arg === '--headed') {
      opts.headed = true;
    } else if (arg === '--verbose') {
      opts.verbose = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node apps/docs/scripts/capture/seed-demo-data.mjs [--base-url https://app.localhost] [--headed] [--verbose]',
      );
      process.exit(0);
    }
  }
  opts.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  return opts;
}

const DEMO = {
  customers: [
    {
      legalName: 'Everest Solar Supplies',
      pan: '602345678',
      industry: 'Renewable energy equipment',
      addressLine: 'Jawalakhel Road 18',
      city: 'Lalitpur',
      contactName: 'Sujan Maharjan',
      email: 'sujan@everestsolar.example',
    },
    {
      legalName: 'Annapurna Cold Storage',
      pan: '603456789',
      industry: 'Cold chain and warehousing',
      addressLine: 'Lakeside Road 6',
      city: 'Pokhara',
      contactName: 'Bina Thapa',
      email: 'bina@annapurnacold.example',
    },
  ],
  vendor: {
    legalName: 'Lumbini Agro Mills',
    pan: '604567890',
    addressLine: 'Bhairahawa Industrial Area',
    city: 'Bhairahawa',
    contactName: 'Ramesh Yadav',
  },
  leads: {
    converting: {
      title: 'Solar rooftop installation - Himalayan Solar Cooperative',
      company: 'Himalayan Solar Cooperative Pvt. Ltd.',
      contact: 'Prakash Adhikari',
      email: 'prakash@himalayansolar.example',
      source: 'referral',
      expectedValue: '1850000',
      requirement:
        '10 kW rooftop solar array with net metering, battery backup and annual maintenance.',
      address: 'Lazimpat Road 12',
      city: 'Kathmandu',
      pan: '605678901',
    },
    open: {
      title: 'Cold chain monitoring for Gandaki Dairy',
      company: 'Gandaki Dairy Cooperative',
      contact: 'Meera Gurung',
      email: 'meera@gandakidairy.example',
      source: 'website',
      expectedValue: '640000',
      requirement:
        'Temperature sensors for two milk chilling tanks with SMS alerts and monthly reports.',
    },
  },
  quotation: {
    lineTitle: 'Solar rooftop installation 10 kW',
    rate: '450000',
    unit: 'lot',
  },
  project: {
    name: 'Kathmandu Solar Rooftop Rollout',
    description:
      'Install 10 kW rooftop solar with net metering for Himalayan Solar Cooperative and hand over O&M documents.',
    customerName: 'Himalayan Solar Cooperative Pvt. Ltd.',
  },
  purchaseRequest: {
    marker: 'HIMALAYAN-DEMO-PR-001',
    budgetCode: 'OPS-2083',
    description: 'Solar hybrid inverter 5 kW',
    unit: 'pcs',
    quantity: '4',
    unitPrice: '48500.00',
    justification: 'Quarterly warehouse equipment for the Kathmandu hub - HIMALAYAN-DEMO-PR-001',
  },
  rfq: {
    deadlineDate: '2027-01-15',
    deadlineTime: '17:00',
    vendorSearch: 'Dev Vendor',
    vendorOption: 'Dev Vendor Co',
  },
};

function log(...args) {
  console.log(...args);
}

async function waitFor(fn, { timeout = 15000, interval = 150, label = 'condition' } = {}) {
  const started = Date.now();
  let lastErr;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() - started > timeout) {
      throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

const TRIGGER = 'button[aria-haspopup="listbox"]';

function selectByLabel(scope, label) {
  if (typeof label !== 'string') {
    return scope.locator(TRIGGER).and(scope.getByLabel(label));
  }
  const attr = label.replace(/(["\\])/g, '\\$1');
  return scope
    .locator(TRIGGER)
    .and(scope.getByLabel(label, { exact: true }).or(scope.locator(`[aria-label="${attr}"]`)));
}

function selectByName(scope, name) {
  const attr = name.replace(/(["\\])/g, '\\$1');
  return scope.locator(`input[type="hidden"][name="${attr}"]`).locator('xpath=..').locator(TRIGGER);
}

async function chooseOption(trigger, choice) {
  await trigger.click();
  await waitFor(async () => (await trigger.getAttribute('aria-expanded')) === 'true', {
    label: 'dropdown to open',
  });
  const id = await trigger.getAttribute('aria-controls');
  const list = id ? trigger.page().locator(`[id="${id}"]`) : trigger.page().getByRole('listbox');
  await list.getByRole('option').first().waitFor({ state: 'visible', timeout: 8000 });
  const options = list.getByRole('option');
  let option;
  if (typeof choice === 'string') {
    const key = (choice === '' ? '__empty__' : choice).replace(/(["\\])/g, '\\$1');
    option = list.locator(`[role="option"][data-key="${key}"]`);
  } else if (choice && typeof choice === 'object' && 'index' in choice) {
    option = options.nth(choice.index);
  } else {
    option = options.filter({ hasText: choice.label }).first();
  }
  await option.click();
  await waitFor(async () => (await trigger.getAttribute('aria-expanded')) === 'false', {
    label: 'dropdown to close',
  });
}

async function chooseFirstRealOption(trigger) {
  await trigger.click();
  await waitFor(async () => (await trigger.getAttribute('aria-expanded')) === 'true', {
    label: 'dropdown to open',
  });
  const id = await trigger.getAttribute('aria-controls');
  const list = id ? trigger.page().locator(`[id="${id}"]`) : trigger.page().getByRole('listbox');
  await list.getByRole('option').first().waitFor({ state: 'visible', timeout: 8000 });
  const labels = (await list.getByRole('option').allInnerTexts()).map((t) => t.trim());
  const picked = labels.find((label) => label && !/^(Choose|Select|Loading)\b/i.test(label));
  await trigger.page().keyboard.press('Escape');
  await waitFor(async () => (await trigger.getAttribute('aria-expanded')) === 'false', {
    label: 'dropdown to close',
  });
  if (!picked) return null;
  await chooseOption(trigger, { label: new RegExp(`^${escapeRegex(picked)}$`) });
  return picked;
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fillDateField(page, label, iso, time) {
  const [year, month, day] = iso.split('-');
  const name = (segment) =>
    typeof label === 'string'
      ? new RegExp(`${segment}.*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')
      : new RegExp(`${segment}.*${label.source}`, label.flags.includes('i') ? 'i' : '');
  for (const [segment, value] of [
    ['month', month],
    ['day', day],
    ['year', year],
  ]) {
    await page
      .getByRole('spinbutton', { name: name(segment) })
      .first()
      .pressSequentially(value);
  }
  if (time === undefined) return;
  const [hours, minutes] = time.split(':').map(Number);
  const period = page.getByRole('spinbutton', { name: name('AM/PM') }).first();
  const twelveHour = (await period.count()) > 0;
  const shown = twelveHour ? hours % 12 || 12 : hours;
  await page
    .getByRole('spinbutton', { name: name('hour') })
    .first()
    .pressSequentially(String(shown).padStart(2, '0'));
  await page
    .getByRole('spinbutton', { name: name('minute') })
    .first()
    .pressSequentially(String(minutes).padStart(2, '0'));
  if (twelveHour) await period.pressSequentially(hours >= 12 ? 'PM' : 'AM');
}

async function pickFromCombobox(page, label, search, optionText) {
  const box = page.getByRole('combobox', { name: label, exact: true });
  await waitFor(
    async () => {
      try {
        await box.click({ timeout: 4000 });
        await box.fill(search, { timeout: 4000 });
        const option = page.getByRole('option').filter({ hasText: optionText }).first();
        await option.click({ timeout: 6000 });
        await option.waitFor({ state: 'hidden', timeout: 2000 });
        return true;
      } catch {
        return false;
      }
    },
    { timeout: 30_000, interval: 300, label: `combobox "${label}"` },
  );
}

async function openPath(page, baseUrl, pathname) {
  const url = `${baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.waitForTimeout(300);
}

async function findListRow(page, baseUrl, listPath, needle, linkPrefix) {
  const sep = listPath.includes('?') ? '&' : '?';
  const url = `${listPath}${sep}q=${encodeURIComponent(needle)}`;
  await openPath(page, baseUrl, url);
  const rows = page.locator('main table tbody tr');
  const count = Math.min(await rows.count(), 100);
  for (let i = 0; i < count; i++) {
    const row = rows.nth(i);
    const text = ((await row.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
    if (!text.includes(needle)) continue;
    const links = row.locator('a[href]');
    const linkCount = await links.count();
    for (let j = 0; j < linkCount; j++) {
      const href = await links
        .nth(j)
        .getAttribute('href')
        .catch(() => null);
      if (href && href.startsWith(linkPrefix)) {
        return { href, text };
      }
    }
  }
  return null;
}

async function mainBody(page) {
  return (
    (await page
      .locator('main')
      .innerText()
      .catch(() => '')) || ''
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function idFromUrl(url) {
  return /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i.exec(
    url,
  )?.[1];
}

function pathFromUrl(url) {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

async function createCustomer(page, baseUrl, data) {
  const existing = await findListRow(page, baseUrl, '/customers', data.legalName, '/customers/');
  if (existing) {
    log(`  = customer exists: ${data.legalName} (${existing.href})`);
    return { skipped: true, href: existing.href };
  }
  await openPath(page, baseUrl, '/customers/new');
  await page.getByLabel('Organization legal name').fill(data.legalName);
  if (data.industry)
    await page
      .getByLabel('Industry')
      .fill(data.industry)
      .catch(() => {});
  const address = page.getByRole('region', { name: 'Business Address' });
  await address.getByLabel('Address', { exact: true }).fill(data.addressLine);
  await address.getByLabel('City', { exact: true }).fill(data.city);
  const contact = page.getByRole('region', { name: 'Primary Contact' });
  await contact.getByLabel('Full name').fill(data.contactName);
  await contact.getByLabel('Email 1 address', { exact: true }).fill(data.email);
  await page.getByLabel('PAN or VAT number').fill(data.pan);

  for (let attempt = 0; attempt < 3; attempt++) {
    const createBtn = page.getByRole('button', { name: /^(Create Organization|Create anyway)$/ });
    if (
      attempt === 0 ||
      (await page.getByRole('button', { name: 'Create Organization', exact: true }).count()) > 0
    ) {
      await page.getByRole('button', { name: 'Create Organization', exact: true }).click();
    }
    try {
      await waitFor(
        async () => {
          const url = page.url();
          if (/\/customers\/[0-9a-f-]{36}/i.test(url)) return true;
          const duplicate = page.getByRole('button', { name: 'Create anyway', exact: true });
          if (await duplicate.isVisible().catch(() => false)) {
            await duplicate.click();
            const dialog = page.getByRole('dialog', { name: /Create anyway\?/ });
            await dialog.getByLabel('Reason').fill('Distinct fictional demo organization for docs');
            await dialog.getByRole('button', { name: 'Create anyway', exact: true }).click();
          }
          return false;
        },
        { timeout: 20_000, label: `customer "${data.legalName}" to be created` },
      );
      break;
    } catch (err) {
      if (attempt === 2) {
        const alert = await page
          .getByRole('alert')
          .allInnerTexts()
          .catch(() => []);
        throw new Error(`${err.message}. Alerts: ${alert.join(' | ')}`);
      }
    }
  }
  const href = pathFromUrl(page.url());
  log(`  + customer created: ${data.legalName} (${href})`);
  return { skipped: false, href };
}

async function createVendor(page, baseUrl, data) {
  const existing = await findListRow(page, baseUrl, '/vendors', data.legalName, '/vendors/');
  if (existing) {
    log(`  = vendor exists: ${data.legalName} (${existing.href})`);
    return { skipped: true, href: existing.href };
  }
  await openPath(page, baseUrl, '/vendors/new');
  await page.getByLabel('Legal name').fill(data.legalName);
  await page.getByLabel('Contact name', { exact: true }).fill(data.contactName);
  await page.getByRole('textbox', { name: 'PAN', exact: true }).fill(data.pan);
  await page.getByLabel('Address', { exact: true }).fill(data.addressLine);
  await page.getByLabel('City', { exact: true }).fill(data.city);
  await page.getByRole('button', { name: 'Add vendor', exact: true }).click();
  await waitFor(async () => /\/vendors\/[0-9a-f-]{36}/i.test(page.url()), {
    timeout: 20_000,
    label: `vendor "${data.legalName}" to be created`,
  });
  const href = pathFromUrl(page.url());
  log(`  + vendor created: ${data.legalName} (${href})`);
  return { skipped: false, href };
}

async function ensureLeadOwner(page) {
  const owner = page.getByRole('combobox', { name: 'Lead owner', exact: true });
  if ((await owner.count()) === 0) return;
  if ((await owner.inputValue().catch(() => '')) !== '') return;
  await owner.click();
  const first = page.getByRole('option').first();
  await first.waitFor({ state: 'visible', timeout: 8000 });
  await first.click();
}

async function createLead(page, baseUrl, data) {
  await openPath(page, baseUrl, '/leads/new');
  await page.getByRole('textbox', { name: 'Lead title', exact: true }).fill(data.title);
  await chooseOption(selectByName(page, 'source'), data.source);
  await page
    .getByRole('combobox', { name: 'Company or organization', exact: true })
    .fill(data.company);
  await page.getByLabel('Contact person').fill(data.contact);
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(data.email);
  const expected = page.locator('input[name="expectedValue"]');
  if ((await expected.count()) > 0) await expected.fill(data.expectedValue).catch(() => {});
  const requirement = page.locator('textarea[name="requirement"]');
  if ((await requirement.count()) > 0) await requirement.fill(data.requirement).catch(() => {});
  await ensureLeadOwner(page);
  await page.getByRole('button', { name: 'Create lead', exact: true }).click();
  await waitFor(
    async () => {
      const heading = await page
        .getByRole('heading', { level: 1 })
        .first()
        .innerText()
        .catch(() => '');
      return heading.includes(data.title) || /\/leads\/[0-9a-f-]{36}/i.test(page.url());
    },
    { timeout: 25_000, label: `lead "${data.title}" to be created` },
  );
  const href = pathFromUrl(page.url());
  log(`  + lead created: ${data.title} (${href})`);
  return { href };
}

async function ensureLeadExists(page, baseUrl, data) {
  const existing = await findListRow(page, baseUrl, '/leads', data.title, '/leads/');
  if (existing) {
    log(`  = lead exists: ${data.title} (${existing.href})`);
    return existing;
  }
  return createLead(page, baseUrl, data);
}

async function markLeadContacted(page) {
  await page.getByRole('button', { name: 'Mark contacted', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark this lead contacted?' });
  await dialog.getByRole('radio', { name: 'Call', exact: true }).click();
  await dialog.getByLabel('Note', { exact: true }).fill('Discovery call on rooftop solar scope');
  await dialog.getByRole('button', { name: 'Mark contacted', exact: true }).click();
  await page.getByText('Moved to Contacted.').waitFor({ state: 'visible', timeout: 15_000 });
  await waitFor(
    async () =>
      (await page.getByRole('button', { name: 'Qualify', exact: true }).count()) > 0 ||
      (await page.getByRole('button', { name: /Convert to opportunity/i }).count()) > 0,
    { label: 'lead to become Contacted' },
  );
}

async function qualifyLead(page) {
  await page.getByRole('button', { name: 'Qualify', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Qualify this lead?' });
  await dialog.getByRole('button', { name: 'Qualify lead', exact: true }).click();
  await page.getByText('Moved to Qualified.').waitFor({ state: 'visible', timeout: 15_000 });
  await waitFor(
    async () => (await page.getByRole('button', { name: /Convert to opportunity/i }).count()) > 0,
    { label: 'lead to become Qualified' },
  );
}

async function convertLead(page, data) {
  await page.getByRole('button', { name: /Convert to opportunity/i }).click();
  const dialog = page.getByRole('dialog', { name: 'Convert lead to opportunity' });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  const address = dialog.getByLabel('Address', { exact: true });
  if ((await address.count()) > 0 && (await address.inputValue()) === '') {
    await address.fill(data.address);
  }
  const city = dialog.getByLabel('City', { exact: true });
  if ((await city.count()) > 0 && (await city.inputValue()) === '') {
    await city.fill(data.city);
  }
  const pan = dialog.getByLabel(/PAN or VAT number/i);
  if ((await pan.count()) > 0 && (await pan.inputValue().catch(() => '')) === '') {
    await pan.fill(data.pan).catch(() => {});
  }
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByRole('button', { name: 'Convert', exact: true }).click();
  await waitFor(async () => /\/opportunities\/[0-9a-f-]{36}$/i.test(new URL(page.url()).pathname), {
    timeout: 30_000,
    label: 'lead conversion to reach the opportunity',
  });
  const oppPath = new URL(page.url()).pathname;
  const oppId = idFromUrl(page.url());
  log(`  + opportunity created from lead (${oppPath})`);
  return { oppId, oppPath };
}

async function ensureOpportunity(page, baseUrl, leadData) {
  const oppExisting = await findListRow(
    page,
    baseUrl,
    '/opportunities',
    leadData.title,
    '/opportunities/',
  );
  if (oppExisting) {
    log(`  = opportunity exists: ${leadData.title} (${oppExisting.href})`);
    return { oppId: idFromUrl(oppExisting.href), oppPath: oppExisting.href };
  }
  const lead = await ensureLeadExists(page, baseUrl, leadData);
  await openPath(page, baseUrl, lead.href);
  for (let step = 0; step < 6; step++) {
    if (/\/opportunities\/[0-9a-f-]{36}/i.test(page.url())) {
      return { oppId: idFromUrl(page.url()), oppPath: new URL(page.url()).pathname };
    }
    if (
      await page
        .getByRole('button', { name: /Convert to opportunity/i })
        .isVisible()
        .catch(() => false)
    ) {
      return convertLead(page, leadData);
    }
    if (
      await page
        .getByRole('button', { name: 'Qualify', exact: true })
        .isVisible()
        .catch(() => false)
    ) {
      await qualifyLead(page);
      continue;
    }
    if (
      await page
        .getByRole('button', { name: 'Mark contacted', exact: true })
        .isVisible()
        .catch(() => false)
    ) {
      await markLeadContacted(page);
      continue;
    }
    const oppLink = page.locator('a[href^="/opportunities/"]').first();
    if ((await oppLink.count()) > 0) {
      const href = await oppLink.getAttribute('href');
      return { oppId: idFromUrl(href), oppPath: href };
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`Lead "${leadData.title}" did not reach a convertable state`);
}

async function ensureQuotation(page, baseUrl, oppId, customerName, quoteData) {
  const existing = await findListRow(page, baseUrl, '/quotations', customerName, '/quotations/');
  if (existing) {
    log(`  = quotation exists for ${customerName} (${existing.href})`);
    return { skipped: true, href: existing.href };
  }
  await openPath(page, baseUrl, `/quotations/new?opportunityId=${oppId}&another=1`);
  await page.getByRole('heading', { name: 'New quotation', level: 1 }).waitFor({ timeout: 20_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await page.getByRole('radio', { name: 'Services', exact: true }).check();
  await page.getByRole('button', { name: 'Add line', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'Add line' });
  await add.waitFor({ state: 'visible', timeout: 10_000 });
  await add.getByLabel('Title').fill(quoteData.lineTitle);
  const addOption = page.getByRole('option', {
    name: `Add "${quoteData.lineTitle}"`,
    exact: true,
  });
  await addOption.waitFor({ state: 'visible', timeout: 10_000 });
  await addOption.click();
  await add.getByRole('combobox', { name: 'Unit', exact: true }).fill(quoteData.unit);
  await page.getByRole('option', { name: quoteData.unit, exact: true }).click();
  await add.getByRole('spinbutton', { name: 'Quantity' }).fill('1');
  await add.getByRole('textbox', { name: /^Rate \(/ }).fill(quoteData.rate);
  await chooseOption(selectByLabel(add, 'Tax code'), { index: 0 });
  await add.getByRole('button', { name: 'Add line', exact: true }).click();
  await page
    .getByRole('table', { name: 'Quotation lines' })
    .getByText(quoteData.lineTitle)
    .waitFor({ state: 'visible', timeout: 15_000 });
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await waitFor(
    async () => {
      if (/\/quotations\/[0-9a-f-]{36}\/edit\?saved=1/i.test(page.url())) return true;
      const heading = await page
        .getByRole('heading', { level: 1 })
        .first()
        .innerText()
        .catch(() => '');
      return /\/quotations\/[0-9a-f-]{36}\/edit/.test(page.url()) && /^QT-/.test(heading);
    },
    { timeout: 30_000, label: 'quotation draft to be saved' },
  );
  const href = new URL(page.url()).pathname;
  log(`  + quotation draft created for ${customerName} (${href})`);
  return { skipped: false, href };
}

async function createPurchaseRequest(page, baseUrl, data) {
  await openPath(page, baseUrl, '/procurement/requests/new');
  await page
    .getByRole('heading', { name: 'New purchase request', level: 1 })
    .waitFor({ timeout: 20_000 });
  await fillDateField(page, 'Needed by', '2027-01-15');
  await chooseOption(selectByName(page, 'departmentId'), { label: /operations/i });
  await chooseOption(selectByName(page, 'costCenterId'), { label: /operations/i }).catch(
    async () => {
      await chooseFirstRealOption(selectByName(page, 'costCenterId'));
    },
  );
  await page.getByLabel('Budget code').fill(data.budgetCode);
  await page.getByLabel('Why is this needed?').fill(data.justification);
  await page.getByLabel('Description', { exact: true }).fill(data.description);
  await page.getByLabel('Unit', { exact: true }).fill(data.unit);
  await page.getByLabel('Quantity', { exact: true }).fill(data.quantity);
  await page.getByLabel(/Estimated unit price/).fill(data.unitPrice);
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await waitFor(async () => /\/procurement\/requests\/[0-9a-f-]{36}\?created=1/i.test(page.url()), {
    timeout: 30_000,
    label: 'purchase request draft to be saved',
  });
  const prId = idFromUrl(page.url());
  const href = new URL(page.url()).pathname;
  log(`  + purchase request draft created (${href})`);
  return { prId, href };
}

async function approveInInbox(page, baseUrl, needle, comment) {
  await openPath(page, baseUrl, '/inbox');
  const row = page
    .getByRole('table', { name: 'Waiting approvals' })
    .getByRole('row')
    .filter({ hasText: needle });
  await waitFor(
    async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
      return (await row.count()) > 0;
    },
    { timeout: 45_000, interval: 1500, label: `inbox approval row for ${needle}` },
  );
  await row.first().getByRole('link').first().click();
  await waitFor(async () => /\/inbox\/[0-9a-f-]{36}$/i.test(new URL(page.url()).pathname), {
    timeout: 20_000,
    label: 'inbox request detail',
  });
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve request' });
  await dialog.getByPlaceholder('Anything the requester should know').fill(comment);
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await waitFor(async () => /\/inbox\?decided=approve/.test(page.url()), {
    timeout: 30_000,
    label: 'inbox approval to be recorded',
  });
}

async function ensurePurchaseRequestAndRfq(procPage, deptPage, baseUrl, data) {
  let prRow = await findListRow(
    procPage,
    baseUrl,
    '/procurement/requests',
    data.purchaseRequest.marker,
    '/procurement/requests/',
  );
  if (prRow) {
    log(`  = purchase request exists (${prRow.href})`);
  } else {
    const created = await createPurchaseRequest(procPage, baseUrl, data.purchaseRequest);
    prRow = { href: created.href };
  }
  const prPath = prRow.href.replace(/[?&]created=1/, '');
  const prId = idFromUrl(prPath);

  await openPath(procPage, baseUrl, prPath);
  const initialBody = await mainBody(procPage);
  if (
    /Submit for approval/i.test(initialBody) &&
    (await procPage
      .getByRole('button', { name: 'Submit for approval', exact: true })
      .isVisible()
      .catch(() => false))
  ) {
    await procPage.getByRole('button', { name: 'Submit for approval', exact: true }).click();
    const dialog = procPage.getByRole('dialog', { name: 'Submit for approval?' });
    await dialog.getByRole('button', { name: 'Submit for approval', exact: true }).click();
    await procPage
      .getByText('Awaiting approval', { exact: true })
      .first()
      .waitFor({ timeout: 20_000 });
    log('  + purchase request submitted for approval');
  }

  await openPath(procPage, baseUrl, prPath);
  let detailBody = await mainBody(procPage);
  const hasStart = async () =>
    (await procPage.getByRole('link', { name: 'Start RFQ', exact: true }).count()) > 0 &&
    (await procPage
      .getByRole('link', { name: 'Start RFQ', exact: true })
      .isVisible()
      .catch(() => false));
  const hasOpen = async () =>
    (await procPage.getByRole('link', { name: 'Open RFQ', exact: true }).count()) > 0 &&
    (await procPage
      .getByRole('link', { name: 'Open RFQ', exact: true })
      .isVisible()
      .catch(() => false));
  if (!(await hasStart()) && !(await hasOpen())) {
    const number = (
      await procPage
        .getByRole('heading', { level: 1 })
        .first()
        .innerText()
        .catch(() => '')
    ).trim();
    if (number) {
      await approveInInbox(deptPage, baseUrl, number, 'Approved for demo sourcing');
      log(`  + purchase request ${number} approved by department head`);
    }
  }

  await waitFor(
    async () => {
      await openPath(procPage, baseUrl, prPath);
      return (await hasStart()) || (await hasOpen());
    },
    { timeout: 45_000, interval: 1200, label: 'purchase request to become department approved' },
  );

  if (await hasOpen()) {
    log('  = RFQ already exists for the purchase request');
    return { prId };
  }

  await procPage.getByRole('link', { name: 'Start RFQ', exact: true }).click();
  await waitFor(async () => /\/procurement\/rfqs\/new/.test(new URL(procPage.url()).pathname), {
    timeout: 20_000,
    label: 'new RFQ form',
  });
  await settlePage(procPage);
  await fillDateField(procPage, 'Quotation deadline', data.rfq.deadlineDate, data.rfq.deadlineTime);
  await pickFromCombobox(procPage, 'Add a vendor', data.rfq.vendorSearch, data.rfq.vendorOption);
  await waitFor(async () => (await procPage.locator('input[name="vendorIds"]').count()) >= 1, {
    timeout: 15_000,
    label: 'invited vendor to be added to the RFQ',
  });
  await procPage.getByRole('button', { name: 'Open RFQ', exact: true }).click();
  await waitFor(async () => /\/procurement\/rfqs\/[0-9a-f-]{36}\?created=1/i.test(procPage.url()), {
    timeout: 30_000,
    label: 'RFQ to be opened',
  });
  const rfqPath = new URL(procPage.url()).pathname;
  log(`  + RFQ opened for the purchase request (${rfqPath})`);
  return { prId, rfqPath };
}

async function ensureDefaultChart(page, baseUrl) {
  await openPath(page, baseUrl, '/accounting/accounts');
  const body = await mainBody(page);
  if (!/No accounts yet/i.test(body)) {
    log('  = chart of accounts already loaded');
    return;
  }
  const load = page.getByRole('button', { name: /Load default chart/i }).first();
  if ((await load.count()) === 0 || !(await load.isVisible().catch(() => false))) {
    log('  ! chart of accounts missing and Load default chart is not available to this role');
    return;
  }
  await load.click();
  const dialog = page.getByRole('dialog', { name: /Load the default chart/i });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  await dialog.getByRole('button', { name: 'Load default chart', exact: true }).click();
  await waitFor(
    async () => {
      const text = await mainBody(page);
      return /Chart of accounts/.test(text) && !/No accounts yet/i.test(text) && /1000/.test(text);
    },
    { timeout: 30_000, interval: 600, label: 'default chart of accounts to load' },
  );
  log('  + default chart of accounts loaded');
}

async function ensureProject(page, baseUrl, data) {
  const existing = await findListRow(page, baseUrl, '/projects', data.project.name, '/projects/');
  if (existing) {
    log(`  = project exists: ${data.project.name}`);
    return;
  }
  await openPath(page, baseUrl, '/projects');
  const createBtn = page.getByRole('button', { name: 'Create Project', exact: true });
  if ((await createBtn.count()) === 0 || !(await createBtn.isVisible().catch(() => false))) {
    log('  ! Create Project is not available to this role');
    return;
  }
  await createBtn.click();
  const dialog = page.getByRole('dialog', { name: 'Create Project' });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  await dialog.getByLabel('Name', { exact: true }).fill(data.project.name);
  const manager = dialog.getByRole('combobox', { name: 'Project Manager', exact: true });
  await manager.click();
  const firstPerson = page.getByRole('option').first();
  await firstPerson.waitFor({ state: 'visible', timeout: 8000 });
  await firstPerson.click();
  await dialog.getByLabel('Description', { exact: true }).fill(data.project.description);
  await dialog.getByRole('button', { name: 'Create Project', exact: true }).click();
  await waitFor(async () => /\/projects\/[0-9a-f-]{36}/i.test(new URL(page.url()).pathname), {
    timeout: 25_000,
    label: 'project to be created',
  });
  log(`  + project created: ${data.project.name} (${new URL(page.url()).pathname})`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { baseUrl } = opts;
  log(`Seeding Nepal demo data against ${baseUrl}`);

  const browser = await launchBrowser({ headed: opts.headed });
  const contexts = new Map();

  async function pageFor(role) {
    if (contexts.has(role)) return contexts.get(role).page;
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      colorScheme: 'light',
      locale: 'en-US',
      timezoneId: 'Asia/Kathmandu',
      ignoreHTTPSErrors: baseUrl.startsWith('https:'),
    });
    const page = await context.newPage();
    const who = await loginDevAccount(page, baseUrl, role);
    contexts.set(role, { context, page });
    log(`Signed in as ${who.key} (${who.username})`);
    return page;
  }

  try {
    const sales = await pageFor('sales');
    log('\nCustomers');
    for (const customer of DEMO.customers) {
      await createCustomer(sales, baseUrl, customer);
    }

    log('\nLeads, opportunity and quotation');
    const openLead = await ensureLeadExists(sales, baseUrl, DEMO.leads.open);
    void openLead;
    const opportunity = await ensureOpportunity(sales, baseUrl, DEMO.leads.converting);
    const convertedCustomer = DEMO.leads.converting.company;
    await ensureQuotation(sales, baseUrl, opportunity.oppId, convertedCustomer, DEMO.quotation);

    const procurement = await pageFor('procurement');
    log('\nVendor');
    await createVendor(procurement, baseUrl, DEMO.vendor);

    log('\nPurchase request and RFQ');
    const depthead = await pageFor('depthead');
    await ensurePurchaseRequestAndRfq(procurement, depthead, baseUrl, DEMO);

    const accountant = await pageFor('accountant');
    log('\nAccounting setup');
    await ensureDefaultChart(accountant, baseUrl);

    const founder = await pageFor('founder');
    log('\nProject');
    try {
      await ensureProject(founder, baseUrl, DEMO);
    } catch (err) {
      log(`  ! optional project seed skipped: ${err instanceof Error ? err.message : String(err)}`);
    }

    log('\nDemo data seed complete.');
  } finally {
    await Promise.all([...contexts.values()].map(({ context }) => context.close().catch(() => {})));
    await browser.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
