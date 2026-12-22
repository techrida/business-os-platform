import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_MEDIA_DIR,
  attachMediaToDoc,
  captureAnnotatedShot,
  createClipClock,
  encodeClip,
  injectAmberCursor,
  launchBrowser,
  loginDevAccount,
  moveCursorAndClick,
  moveCursorTo,
  settlePage,
  REPO_ROOT,
} from './capture-lib.mjs';

const VIEWPORT = { width: 1280, height: 800 };
const AUTH_STATE_DIR = path.join(REPO_ROOT, '.dev/media-auth');
const AUTH_STATE_MAX_AGE_MS = 15 * 60_000;

function parseArgs(argv) {
  const opts = {
    baseUrl: 'http://127.0.0.1:3000',
    portalUrl: 'http://127.0.0.1:3002',
    only: null,
    headed: false,
    outDir: DEFAULT_MEDIA_DIR,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--only' && argv[i + 1]) {
      opts.only = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith('--only=')) {
      opts.only = arg
        .slice('--only='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--base-url' && argv[i + 1]) {
      opts.baseUrl = argv[++i];
    } else if (arg.startsWith('--base-url=')) {
      opts.baseUrl = arg.slice('--base-url='.length);
    } else if (arg === '--portal-url' && argv[i + 1]) {
      opts.portalUrl = argv[++i];
    } else if (arg.startsWith('--portal-url=')) {
      opts.portalUrl = arg.slice('--portal-url='.length);
    } else if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (arg === '--headed') {
      opts.headed = true;
    }
  }
  return opts;
}

function authStateFile(baseUrl, role) {
  const host = new URL(baseUrl).host.replace(/[^a-z0-9.-]/g, '_');
  return path.join(AUTH_STATE_DIR, `${host}-${role}.json`);
}

async function ensureAuthState(browser, baseUrl, role, cache) {
  const key = `${new URL(baseUrl).origin}|${role}`;
  if (cache.has(key)) return cache.get(key);
  const file = authStateFile(baseUrl, role);
  if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < AUTH_STATE_MAX_AGE_MS) {
    cache.set(key, file);
    return file;
  }
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: 'Asia/Kathmandu',
    ignoreHTTPSErrors: baseUrl.startsWith('https:'),
  });
  try {
    const page = await context.newPage();
    await loginDevAccount(page, baseUrl, role);
    fs.mkdirSync(AUTH_STATE_DIR, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await context.storageState({ path: tmp });
    fs.renameSync(tmp, file);
  } finally {
    await context.close();
  }
  cache.set(key, file);
  return file;
}

async function gotoAndSettle(page, url, headingRe) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  if (headingRe) {
    await page
      .getByRole('heading', { level: 1 })
      .filter({ hasText: headingRe })
      .first()
      .waitFor({ state: 'visible', timeout: 20_000 })
      .catch(() => {});
  }
  await page.waitForTimeout(250);
}

async function pick(page, candidates) {
  for (const candidate of candidates) {
    try {
      const locator = typeof candidate === 'function' ? candidate() : candidate;
      if (!locator) continue;
      const first = locator.first();
      if ((await first.count()) > 0 && (await first.isVisible().catch(() => false))) return first;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

async function firstRowLink(page, prefix, excludes = []) {
  const links = page.locator(`main a[href^="${prefix}"], a[href^="${prefix}"]`);
  const count = Math.min(await links.count(), 80);
  for (let i = 0; i < count; i++) {
    const link = links.nth(i);
    const href = (await link.getAttribute('href').catch(() => null)) ?? '';
    if (!href.startsWith(prefix)) continue;
    if (excludes.some((part) => href.includes(part))) continue;
    if (await link.isVisible().catch(() => false)) return link;
  }
  return null;
}

async function makeTarget(page, id, label, candidates, extra = {}) {
  const locator = await pick(page, candidates);
  if (!locator) return null;
  return { id, label, locator, ...extra };
}

function compactTargets(targets) {
  return targets.filter(Boolean);
}

async function typeInto(locator, text) {
  await locator.click().catch(() => {});
  if (text.length > 25) {
    await locator.fill(text);
    return;
  }
  await locator.pressSequentially(text, { delay: 35 });
}

function setNativeSelect(locator, value, label) {
  return locator
    .evaluate(
      (el, [val, lab]) => {
        if (!(el instanceof HTMLSelectElement)) return false;
        const target =
          [...el.options].find((opt) => opt.value === val) ??
          [...el.options].find(
            (opt) => opt.textContent?.trim().toLowerCase() === lab.toLowerCase(),
          ) ??
          [...el.options].find((opt) => opt.value !== '');
        if (!target) return false;
        el.value = target.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      },
      [value, label],
    )
    .catch(() => false);
}

async function journeyCreateLead(env) {
  const { page, clock, shot } = env;
  const stepShots = {};
  await env.open('/leads', /Leads/i);
  clock.mark(1, 'Open Leads');

  const addLead = await pick(page, [
    () => page.getByRole('link', { name: /^\s*\+?\s*Add lead\s*$/i }),
    () => page.getByRole('button', { name: /^\s*\+?\s*Add lead\s*$/i }),
    () => page.getByRole('link', { name: /new lead|create lead/i }),
    () => page.getByRole('button', { name: /new lead|create lead/i }),
  ]);
  const navLeads = await pick(page, [() => page.getByRole('link', { name: /^\s*Leads\s*$/i })]);
  const search = await pick(page, [
    () => page.getByRole('searchbox'),
    () => page.getByRole('textbox').first(),
  ]);
  const rows = await makeTarget(page, 'lead-row', 'Existing leads list', [
    () => page.locator('main table tbody tr').first(),
  ]);

  stepShots['open-leads'] = await shot('open-leads', {
    alt: 'Business OS Leads page with the sidebar CRM link, search bar, and Add lead action',
    caption: 'Open CRM → Leads and start a new inquiry from the top-right action.',
    targets: compactTargets([
      await makeTarget(
        page,
        'nav-leads',
        'CRM → Leads in sidebar',
        [() => (navLeads ? navLeads : null)],
        { arrow: 'right' },
      ),
      await makeTarget(
        page,
        'btn-add-lead',
        'Add lead action',
        [() => (addLead ? addLead : null)],
        { arrow: 'left', stepNumber: 2 },
      ),
      await makeTarget(
        page,
        'leads-search',
        'Instant search and filter bar',
        [() => (search ? search : null)],
        { stepNumber: 3 },
      ),
      rows,
    ]),
  });

  if (addLead) {
    await moveCursorAndClick(page, addLead);
  } else {
    await page.goto(`${env.appBase}/leads/new`, { waitUntil: 'domcontentloaded' });
  }
  await page.waitForURL(/\/leads\/new/, { timeout: 20_000 }).catch(() => {});
  await settlePage(page);
  clock.mark(2, 'Fill basics');

  const titleBox = await pick(page, [
    () => page.getByRole('textbox', { name: /^Lead title/i }),
    () => page.getByLabel(/^Lead title/i),
  ]);
  if (titleBox) await typeInto(titleBox, 'Website enquiry — Everest Hardware');

  const source = await pick(page, [
    () => page.getByLabel(/^Source/i),
    () => page.getByRole('combobox', { name: /^Source/i }),
  ]);
  if (source) {
    const selected = await setNativeSelect(source, 'referral', 'Referral');
    if (!selected) {
      await source.click().catch(() => {});
      await page.waitForTimeout(300);
      const option = page.getByRole('option', { name: /referral/i }).first();
      if ((await option.count()) > 0) await option.click().catch(() => {});
    }
  }

  const estimated = await pick(page, [
    () => page.getByLabel(/estimated value/i),
    () => page.getByRole('spinbutton', { name: /estimated/i }),
    () => page.getByRole('textbox', { name: /estimated/i }),
  ]);
  if (estimated) await typeInto(estimated, '1250000');

  const followUp = await pick(page, [() => page.getByLabel(/follow[- ]?up/i)]);

  const company = await pick(page, [
    () => page.getByRole('combobox', { name: /Company or organization/i }),
    () => page.getByLabel(/Company or organization/i),
  ]);

  stepShots['fill-basics'] = await shot('fill-basics', {
    alt: 'Business OS New lead form with Lead title, Source, estimated NPR value, and Save lead button',
    caption: 'Nepal-native fields: estimated value in NPR and a Bikram Sambat follow-up date.',
    targets: compactTargets([
      await makeTarget(page, 'panel-basics', 'Lead basics panel', [
        () => page.locator('main form fieldset, main form section, main form').first(),
      ]),
      await makeTarget(
        page,
        'field-title',
        'Lead title field',
        [() => (titleBox ? titleBox : null)],
        { stepNumber: 1 },
      ),
      await makeTarget(
        page,
        'field-value',
        'Estimated value in NPR',
        [() => (estimated ? estimated : null)],
        { stepNumber: 2 },
      ),
      await makeTarget(
        page,
        'field-followup',
        'Follow-up date (BS)',
        [() => (followUp ? followUp : null)],
        { stepNumber: 3 },
      ),
      await makeTarget(
        page,
        'org-lookup',
        'Link an existing organization',
        [() => (company ? company : null)],
        { arrow: 'top' },
      ),
    ]),
  });

  clock.mark(3, 'Save lead');
  const saveBtn = await pick(page, [
    () => page.getByRole('button', { name: /^\s*(Create lead|Save lead)\s*$/i }),
  ]);
  if (saveBtn) {
    await moveCursorAndClick(page, saveBtn);
  }
  await page.waitForTimeout(1200);
  return { stepShots };
}

async function journeyQuotationsOverview(env) {
  const { page, clock, anatomy } = env;
  await env.open('/quotations', /Quotations/i);
  clock.mark(1, 'Open Quotations');

  const navLink = await pick(page, [() => page.getByRole('link', { name: /^\s*Quotations\s*$/i })]);
  const heading = await pick(page, [() => page.getByRole('heading', { level: 1 }).first()]);
  const filter = await pick(page, [
    () => page.getByRole('searchbox'),
    () => page.getByRole('combobox').first(),
    () => page.getByRole('textbox').first(),
  ]);
  const rowLink = await firstRowLink(page, '/quotations/', ['/new']);
  const newBtn = await pick(page, [
    () => page.getByRole('link', { name: /new quotation/i }),
    () => page.getByRole('button', { name: /new quotation/i }),
  ]);
  const targets = compactTargets([
    await makeTarget(page, 'nav-quotations', 'CRM → Quotations in sidebar', [() => navLink], {
      arrow: 'right',
      stepNumber: 1,
    }),
    await makeTarget(page, 'quotation-filters', 'Status and customer filters', [() => filter], {
      stepNumber: 2,
    }),
    await makeTarget(
      page,
      'quotation-rows',
      'Quotation list with status and VAT totals',
      [() => (rowLink ? page.locator('main table tbody tr').first() : null)],
      { stepNumber: 3 },
    ),
    await makeTarget(page, 'quotation-new', 'New quotation action', [() => newBtn], {
      arrow: 'left',
      stepNumber: 4,
    }),
  ]);

  const anatomyShot = await anatomy('quotations-anatomy', {
    alt: 'Business OS Quotations overview showing sidebar, header, filters, and quotation list',
    caption: 'Quotations list tracks drafts through acceptance with 13% VAT totals in NPR.',
    targets,
  });

  clock.mark(2, 'Open a quotation');
  if (rowLink) {
    await moveCursorAndClick(page, rowLink);
    await settlePage(page);
    clock.mark(3, 'Review VAT & timeline');
    const actions = await pick(page, [
      () => page.getByRole('button', { name: /send to client|download pdf/i }).first(),
      () => page.getByRole('link', { name: /download pdf/i }).first(),
    ]);
    if (actions) await moveCursorTo(page, actions, { hoverMs: 350 }).catch(() => {});
  }
  await page.waitForTimeout(1200);
  return { anatomyShot };
}

function overviewJourney(pathname, headingRe, navLabel, rowPrefix, idPrefix, alt, caption) {
  return async (env) => {
    const { page, clock, anatomy } = env;
    await env.open(pathname, headingRe);
    clock.mark(1, `Open ${navLabel}`);

    const navLink = await pick(page, [
      () =>
        page.getByRole('link', {
          name: new RegExp(`^\\s*${navLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'),
        }),
    ]);
    const heading = await pick(page, [() => page.getByRole('heading', { level: 1 }).first()]);
    const filter = await pick(page, [
      () => page.getByRole('searchbox'),
      () => page.getByRole('combobox').first(),
      () => page.getByRole('textbox').first(),
    ]);
    const rowLink = await firstRowLink(page, rowPrefix, ['/new']);
    const primary = await pick(page, [
      () => page.getByRole('link', { name: /new (invoice|sales order|quotation)/i }),
      () => page.getByRole('button', { name: /new (invoice|sales order|quotation)/i }),
    ]);

    const targets = compactTargets([
      await makeTarget(page, `${idPrefix}-nav`, `${navLabel} in sidebar`, [() => navLink], {
        arrow: 'right',
        stepNumber: 1,
      }),
      await makeTarget(page, `${idPrefix}-heading`, `${navLabel} page header`, [() => heading], {
        stepNumber: 2,
      }),
      await makeTarget(
        page,
        `${idPrefix}-filters`,
        'Status, customer, and date filters',
        [() => filter],
        {
          stepNumber: 3,
        },
      ),
      await makeTarget(
        page,
        `${idPrefix}-rows`,
        `${navLabel} list with NPR totals`,
        [() => (rowLink ? page.locator('main table tbody tr').first() : null)],
        { stepNumber: 4 },
      ),
      await makeTarget(page, `${idPrefix}-new`, 'Primary create action', [() => primary], {
        arrow: 'left',
        stepNumber: 5,
      }),
    ]);

    const anatomyShot = await anatomy(`${idPrefix}-anatomy`, { alt, caption, targets });

    clock.mark(2, 'Open a record');
    if (rowLink) {
      await moveCursorAndClick(page, rowLink);
      await settlePage(page);
      clock.mark(3, 'Review details');
      const action = await pick(page, [
        () => page.getByRole('button', { name: /confirm|approve|issue|download pdf/i }).first(),
        () => page.getByRole('link', { name: /download pdf/i }).first(),
      ]);
      if (action) await moveCursorTo(page, action, { hoverMs: 350 }).catch(() => {});
    }
    await page.waitForTimeout(1200);
    return { anatomyShot };
  };
}

async function journeyPoApproval(env) {
  const { page, clock, shot } = env;
  const stepShots = {};
  await env.open('/procurement/orders', /Purchase orders/i);
  clock.mark(1, 'Filter pending POs');

  const navLink = await pick(page, [
    () => page.getByRole('link', { name: /^\s*Purchase orders\s*$/i }),
  ]);
  const statusFilter = await pick(page, [
    () => page.getByLabel(/status/i),
    () => page.getByRole('combobox', { name: /status/i }),
    () => page.getByRole('combobox').first(),
  ]);
  const rowLink = await firstRowLink(page, '/procurement/orders/');
  const approveInline = await pick(page, [
    () => page.getByRole('button', { name: /^\s*Approve\s*$/i }),
  ]);

  stepShots['filter-pending-pos'] = await shot('filter-pending-pos', {
    alt: 'Business OS Purchase orders list with status filters and an Approve button on a pending order',
    caption: 'Filter to Awaiting Approval and narrow to your NPR approval band.',
    spotlightScrim: true,
    targets: compactTargets([
      await makeTarget(
        page,
        'nav-purchase-orders',
        'Purchases → Purchase orders',
        [() => navLink],
        {
          arrow: 'right',
          stepNumber: 1,
        },
      ),
      await makeTarget(page, 'status-filter', 'Status filter', [() => statusFilter], {
        stepNumber: 2,
      }),
      await makeTarget(
        page,
        'po-row',
        'Pending purchase order row',
        [() => (rowLink ? page.locator('main table tbody tr').first() : null)],
        { stepNumber: 3 },
      ),
    ]),
  });

  clock.mark(2, 'Verify PAN, VAT & TDS');
  if (rowLink) {
    await moveCursorAndClick(page, rowLink);
    await settlePage(page);
  }
  const approveDetail = await pick(page, [
    () => page.getByRole('button', { name: /^\s*Approve( purchase order)?\s*$/i }),
    () => page.getByRole('button', { name: /^\s*Approve\s*$/i }),
  ]);
  const heading = await pick(page, [() => page.getByRole('heading', { level: 1 }).first()]);
  const totals = await pick(page, [
    () => page.getByText(/Subtotal|VAT 13%|Total/i).first(),
    () => page.locator('main table').first(),
  ]);

  stepShots['verify-and-approve'] = await shot('verify-and-approve', {
    alt: 'Purchase order detail showing vendor PAN, 13% VAT total, TDS line, and the Approve action',
    caption: 'Verify vendor PAN, 13% VAT, and TDS classification before approving.',
    spotlightScrim: true,
    targets: compactTargets([
      await makeTarget(page, 'po-heading', 'Purchase order header', [() => heading], {
        stepNumber: 1,
      }),
      await makeTarget(page, 'po-totals', 'Subtotal, 13% VAT, and TDS totals', [() => totals], {
        stepNumber: 2,
      }),
      await makeTarget(page, 'po-approve', 'Approve purchase order', [() => approveDetail], {
        arrow: 'left',
        stepNumber: 3,
      }),
    ]),
  });

  clock.mark(3, 'Click Approve');
  if (approveDetail) {
    await moveCursorAndClick(page, approveDetail);
  } else if (approveInline) {
    await moveCursorAndClick(page, approveInline);
  }
  await page.waitForTimeout(1200);
  return { stepShots };
}

async function journeyCustomerQuote(env) {
  const { page, clock, shot } = env;
  const stepShots = {};
  await env.open('/quotations', /Your quotations/i);
  clock.mark(1, 'Open Quotations');

  const navLink = await pick(page, [() => page.getByRole('link', { name: /^\s*Quotations\s*$/i })]);
  const heading = await pick(page, [() => page.getByRole('heading', { level: 1 }).first()]);
  const rowLink = await firstRowLink(page, '/quotations/');

  stepShots['open-quote'] = await shot('open-quote', {
    alt: 'Customer Portal quotations list with status badges and a quotation link',
    caption: 'Customer Portal — quotations sent for your review.',
    targets: compactTargets([
      await makeTarget(
        page,
        'portal-nav-quotations',
        'Quotations in the portal sidebar',
        [() => navLink],
        { arrow: 'right', stepNumber: 1 },
      ),
      await makeTarget(
        page,
        'portal-quotations-heading',
        'Your quotations heading',
        [() => heading],
        {
          stepNumber: 2,
        },
      ),
      await makeTarget(
        page,
        'portal-quotation-row',
        'Quotation awaiting your response',
        [() => (rowLink ? page.locator('main table tbody tr').first() : null)],
        { arrow: 'right', stepNumber: 3 },
      ),
    ]),
  });

  clock.mark(2, 'Review & respond');
  if (rowLink) {
    await moveCursorAndClick(page, rowLink);
    await settlePage(page);
  }

  const pdf = await pick(page, [
    () => page.getByRole('link', { name: /download pdf/i }),
    () => page.getByRole('button', { name: /download pdf/i }),
  ]);
  const changes = await pick(page, [
    () => page.getByRole('button', { name: /request changes/i }),
    () => page.getByText(/reject this quotation/i),
    () => page.getByRole('button', { name: /reject/i }),
  ]);
  const accept = await pick(page, [
    () => page.getByRole('button', { name: /accept quotation|approve quotation/i }),
  ]);

  stepShots['approve-or-request'] = await shot('approve-or-request', {
    alt: 'Customer Portal quotation detail with Download PDF, Request Changes, and Accept quotation actions',
    caption: 'External Customer Portal view — no internal Workspace chrome.',
    targets: compactTargets([
      await makeTarget(page, 'portal-pdf', 'Download PDF copy', [() => pdf], {
        arrow: 'top',
        stepNumber: 1,
      }),
      await makeTarget(page, 'portal-changes', 'Request changes with a comment', [() => changes], {
        arrow: 'top',
        stepNumber: 2,
      }),
      await makeTarget(
        page,
        'portal-approve',
        'Accept quotation to confirm the order',
        [() => accept],
        { arrow: 'top', stepNumber: 3 },
      ),
    ]),
  });

  clock.mark(3, 'Approve or request changes');
  if (accept) {
    await moveCursorTo(page, accept, { hoverMs: 350 }).catch(() => {});
  }
  await page.waitForTimeout(1200);
  return { stepShots };
}

async function journeyVendorRfq(env) {
  const { page, clock, shot } = env;
  const stepShots = {};
  await env.open('/vendor/rfqs', /Requests for quotation/i);
  clock.mark(1, 'Review RFQs');

  const navLink = await pick(page, [() => page.getByRole('link', { name: /^\s*RFQs\s*$/i })]);
  const heading = await pick(page, [() => page.getByRole('heading', { level: 1 }).first()]);
  const rowLink = await firstRowLink(page, '/vendor/rfqs/');

  stepShots['review-rfq'] = await shot('review-rfq', {
    alt: 'Vendor Portal Requests for quotation list with open RFQs and closing dates',
    caption: 'Vendor Portal — open Requests for Quotation addressed to your company.',
    targets: compactTargets([
      await makeTarget(page, 'vendor-nav-rfqs', 'RFQs in the vendor sidebar', [() => navLink], {
        arrow: 'right',
        stepNumber: 1,
      }),
      await makeTarget(
        page,
        'vendor-rfq-heading',
        'Requests for quotation heading',
        [() => heading],
        { stepNumber: 2 },
      ),
      await makeTarget(
        page,
        'vendor-rfq-row',
        'Open request for quotation',
        [() => (rowLink ? page.locator('main table tbody tr').first() : null)],
        { arrow: 'right', stepNumber: 3 },
      ),
    ]),
  });

  clock.mark(2, 'Enter bid');
  if (rowLink) {
    await moveCursorAndClick(page, rowLink);
    await settlePage(page);
  }

  const detailHeading = await pick(page, [() => page.getByRole('heading', { level: 1 }).first()]);
  const submitLink = await pick(page, [
    () => page.getByRole('link', { name: /submit quotation/i }),
    () => page.getByRole('button', { name: /submit quotation/i }),
  ]);
  const deadline = await pick(page, [
    () => page.getByText(/closing|deadline|valid until/i).first(),
  ]);

  stepShots['enter-bid'] = await shot('enter-bid', {
    alt: 'Vendor Portal RFQ detail with specifications, closing date, and Submit quotation action',
    caption: 'Check requested quantities, delivery location, and the closing BS date.',
    targets: compactTargets([
      await makeTarget(
        page,
        'vendor-rfq-detail-heading',
        'RFQ detail heading',
        [() => detailHeading],
        { stepNumber: 1 },
      ),
      await makeTarget(
        page,
        'vendor-rfq-deadline',
        'Closing date and delivery details',
        [() => deadline],
        { stepNumber: 2 },
      ),
      await makeTarget(page, 'vendor-rfq-submit-link', 'Submit quotation', [() => submitLink], {
        arrow: 'left',
        stepNumber: 3,
      }),
    ]),
  });

  clock.mark(3, 'Submit Bid');
  if (submitLink) {
    await moveCursorAndClick(page, submitLink);
    await page.waitForURL(/\/quote$/, { timeout: 20_000 }).catch(() => {});
    await settlePage(page);
  }

  const fileInput = await pick(page, [
    () => page.getByLabel(/^Your quotation/i),
    () => page.locator('input[type="file"]').first(),
  ]);
  const total = await pick(page, [
    () => page.getByLabel(/Total of your quotation/i),
    () => page.getByRole('spinbutton', { name: /total/i }),
  ]);
  const submitBtn = await pick(page, [
    () => page.getByRole('button', { name: /^Submit quotation$/i }),
  ]);
  const bidHeading = await pick(page, [() => page.getByRole('heading', { level: 1 }).first()]);

  stepShots['submit-bid'] = await shot('submit-bid', {
    alt: 'Vendor Portal Submit a quotation form with upload field, total in NPR, and Submit quotation button',
    caption: 'Attach your quotation and enter the total in NPR before submitting.',
    targets: compactTargets([
      await makeTarget(
        page,
        'vendor-bid-heading',
        'Submit a quotation heading',
        [() => bidHeading],
        {
          stepNumber: 1,
        },
      ),
      await makeTarget(page, 'vendor-bid-upload', 'Quotation upload field', [() => fileInput], {
        stepNumber: 2,
      }),
      await makeTarget(page, 'vendor-bid-total', 'Total of your quotation in NPR', [() => total], {
        stepNumber: 3,
      }),
      await makeTarget(page, 'vendor-bid-submit', 'Submit quotation button', [() => submitBtn], {
        arrow: 'left',
        stepNumber: 4,
      }),
    ]),
  });

  if (total) await typeInto(total, '2018180');
  if (submitBtn) {
    await moveCursorTo(page, submitBtn, { hoverMs: 350 }).catch(() => {});
  }
  await page.waitForTimeout(1200);
  return { stepShots };
}

const WAVE_A = [
  {
    slug: 'workspace/crm/leads/create-a-lead',
    app: 'workspace',
    role: 'sales',
    caption: 'Create a lead in the Himalayan Traders Pvt. Ltd. demo tenant — no audio.',
    journey: journeyCreateLead,
  },
  {
    slug: 'workspace/crm/quotations',
    app: 'workspace',
    role: 'sales',
    caption: 'Quotations overview in the Himalayan Traders Pvt. Ltd. demo tenant — no audio.',
    journey: journeyQuotationsOverview,
  },
  {
    slug: 'workspace/sales/sales-orders',
    app: 'workspace',
    role: 'accountant',
    caption: 'Sales orders overview in the Himalayan Traders Pvt. Ltd. demo tenant — no audio.',
    journey: overviewJourney(
      '/sales-orders',
      /Sales orders/i,
      'Sales orders',
      '/sales-orders/',
      'sales-orders',
      'Business OS Sales orders overview showing sidebar, filters, and billing schedule list',
      'Confirmed orders carry billing schedules, delivery holds, and NPR totals.',
    ),
  },
  {
    slug: 'workspace/sales/invoices',
    app: 'workspace',
    role: 'accountant',
    caption: 'Invoices overview in the Himalayan Traders Pvt. Ltd. demo tenant — no audio.',
    journey: overviewJourney(
      '/invoices',
      /Invoices/i,
      'Invoices',
      '/invoices/',
      'invoices',
      'Business OS Invoices overview showing sidebar, filters, aging summary, and invoice list',
      'Draft, approve, and issue tax invoices with 13% VAT in NPR.',
    ),
  },
  {
    slug: 'workspace/purchasing/po-approval',
    app: 'workspace',
    role: 'management',
    caption: 'Purchase order approval in the Himalayan Traders Pvt. Ltd. demo tenant — no audio.',
    journey: journeyPoApproval,
  },
  {
    slug: 'portal/customer/quotes-and-approvals',
    app: 'portal',
    role: 'customer_admin',
    caption: 'Customer Portal quotation review — Himalayan Traders Pvt. Ltd. demo tenant.',
    journey: journeyCustomerQuote,
  },
  {
    slug: 'portal/vendor/rfq-and-bids',
    app: 'portal',
    role: 'vendor',
    caption: 'Vendor Portal RFQ response — Himalayan Traders Pvt. Ltd. demo tenant.',
    journey: journeyVendorRfq,
  },
];

async function runOne(browser, spec, opts, authCache) {
  const baseUrl = spec.app === 'portal' ? opts.portalUrl : opts.baseUrl;
  const authPath = await ensureAuthState(browser, baseUrl, spec.role, authCache);
  const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bos-media-raw-'));
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    colorScheme: 'light',
    reducedMotion: 'no-preference',
    locale: 'en-US',
    timezoneId: 'Asia/Kathmandu',
    ignoreHTTPSErrors: baseUrl.startsWith('https:'),
    storageState: authPath,
    recordVideo: { dir: rawDir, size: VIEWPORT },
  });
  const videoT0 = Date.now();
  const page = await context.newPage();
  await injectAmberCursor(page);

  const clock = createClipClock();
  clock.start();
  let trimStartSec = 0;
  let ready = false;
  const markReady = () => {
    if (ready) return;
    trimStartSec = Math.max(0, (Date.now() - videoT0) / 1000);
    ready = true;
  };

  const env = {
    page,
    appBase: baseUrl.replace(/\/+$/, ''),
    slug: spec.slug,
    outDir: opts.outDir,
    clock,
    open: async (pathname, headingRe) => {
      await gotoAndSettle(page, `${baseUrl.replace(/\/+$/, '')}${pathname}`, headingRe);
      await page.waitForTimeout(400);
      markReady();
    },
    shot: (stepId, shotOpts) =>
      captureAnnotatedShot(page, {
        outDir: opts.outDir,
        slug: spec.slug,
        stepId,
        ...shotOpts,
      }),
    anatomy: (shotId, shotOpts) =>
      captureAnnotatedShot(page, {
        outDir: opts.outDir,
        slug: spec.slug,
        stepId: shotId,
        fullViewport: true,
        ...shotOpts,
      }),
  };

  const result = {};
  let video = null;
  try {
    const out = await spec.journey(env);
    if (out?.anatomyShot) result.anatomyShot = out.anatomyShot;
    if (out?.stepShots && Object.keys(out.stepShots).length > 0) {
      result.stepShots = out.stepShots;
    }
    video = page.video();
    const chapters = clock.chapters();
    await page.close();
    await context.close();
    const rawWebmPath = await video.path();
    const demo = await encodeClip({
      rawWebmPath,
      outDir: opts.outDir,
      slug: spec.slug,
      trimStartSec,
      durationSec: 15,
      chapters,
      caption: spec.caption,
    });
    result.demo = demo;
    result.mediaStatus = 'full-media';
    attachMediaToDoc(spec.slug, result);
  } catch (err) {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
    throw err;
  } finally {
    fs.rmSync(rawDir, { recursive: true, force: true });
  }
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = opts.only
    ? WAVE_A.filter(
        (spec) => opts.only.includes(spec.slug) || opts.only.includes(spec.slug.split('/').pop()),
      )
    : WAVE_A;
  if (selected.length === 0) {
    console.error(`No Wave A slugs matched --only ${opts.only?.join(', ')}`);
    process.exit(1);
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  const browser = await launchBrowser({ headed: opts.headed });
  const authCache = new Map();
  const failures = [];
  try {
    for (const spec of selected) {
      const started = Date.now();
      console.log(`\n▶ ${spec.slug} (${spec.app}, ${spec.role})`);
      try {
        const result = await runOne(browser, spec, opts, authCache);
        const chunks = [];
        if (result.demo) chunks.push(`clip ${result.demo.durationSec}s`);
        if (result.stepShots) chunks.push(`${Object.keys(result.stepShots).length} step shot(s)`);
        if (result.anatomyShot) chunks.push('anatomy shot');
        console.log(`  ✓ ${chunks.join(', ')} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      } catch (err) {
        failures.push({ slug: spec.slug, error: err });
        console.error(`  ✗ ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  console.log(
    `\nWave A complete: ${selected.length - failures.length}/${selected.length} slugs captured.`,
  );
  if (failures.length > 0) {
    for (const failure of failures)
      console.error(`- ${failure.slug}: ${failure.error?.message ?? failure.error}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
