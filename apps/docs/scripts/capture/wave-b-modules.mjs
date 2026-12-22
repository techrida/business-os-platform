/* global document */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_MEDIA_DIR,
  REPO_ROOT,
  attachMediaToDoc,
  captureAnnotatedShot,
  createClipClock,
  encodeClip,
  injectAmberCursor,
  launchBrowser,
  loginDevAccount,
  moveCursorAndClick,
  settlePage,
} from './capture-lib.mjs';

const VIEWPORT = { width: 1280, height: 800 };
const AUTH_STATE_DIR = path.join(REPO_ROOT, '.dev/media-auth');
const AUTH_STATE_MAX_AGE_MS = 15 * 60_000;

function parseArgs(argv) {
  const opts = {
    baseUrl: 'http://127.0.0.1:3000',
    portalUrl: 'http://127.0.0.1:3002',
    only: null,
    lane: null,
    headed: false,
    outDir: DEFAULT_MEDIA_DIR,
    noAttach: false,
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
    } else if (arg === '--lane' && argv[i + 1]) {
      opts.lane = Number(argv[++i]);
    } else if (arg.startsWith('--lane=')) {
      opts.lane = Number(arg.slice('--lane='.length));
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
    } else if (arg === '--no-attach') {
      opts.noAttach = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node apps/docs/scripts/capture/wave-b-modules.mjs [--base-url https://app.localhost] [--portal-url https://portal.localhost] [--lane 1|2|3] [--only <slug>] [--out-dir <dir>] [--headed] [--no-attach]',
      );
      process.exit(0);
    }
  }
  opts.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  opts.portalUrl = opts.portalUrl.replace(/\/+$/, '');
  if (opts.lane !== null && ![1, 2, 3].includes(opts.lane)) {
    throw new Error('--lane must be 1, 2, or 3');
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

async function hideShadowDevPill(page) {
  // The floating Dev persona chip lives inside a shadow root host marked data-marker="BOS_DEV_MENU".
  await page.addInitScript(() => {
    const install = () => {
      if (document.getElementById('__bos-docs-hide-dev-host')) return;
      const style = document.createElement('style');
      style.id = '__bos-docs-hide-dev-host';
      style.textContent =
        '[data-marker="BOS_DEV_MENU"] { display: none !important; visibility: hidden !important; }';
      (document.head || document.documentElement).appendChild(style);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', install, { once: true });
    } else {
      install();
    }
  });
}

async function gotoAndSettle(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page
    .getByRole('heading', { level: 1 })
    .first()
    .waitFor({ state: 'visible', timeout: 15_000 })
    .catch(() => {});
  await page.waitForTimeout(450);
}

async function pick(page, candidates) {
  for (const candidate of candidates) {
    try {
      const locator = typeof candidate === 'function' ? candidate() : candidate;
      if (!locator) continue;
      const first = locator.first();
      if ((await first.count()) === 0) continue;
      if (!(await first.isVisible().catch(() => false))) continue;
      const box = await first.boundingBox().catch(() => null);
      if (box && box.width > 0 && box.height > 0) return first;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function makeTarget(page, id, label, candidates, extra = {}) {
  const locator = await pick(page, candidates);
  if (!locator) return null;
  return { id, label, locator, ...extra };
}

function compactTargets(targets) {
  return targets.filter(Boolean);
}

function numberTargets(targets) {
  return targets.map((target, index) => ({
    ...target,
    stepNumber: target.stepNumber ?? index + 1,
  }));
}

async function revealSidebarLink(page, navLabel, navHref) {
  const nav = page.locator('nav[aria-label="Main"]').first();
  if ((await nav.count()) === 0) return null;
  let link;
  if (navHref) {
    link = nav.locator(`a[href="${navHref}"]`).first();
  } else if (navLabel) {
    link = nav
      .getByRole('link', { name: new RegExp(`^\\s*${escapeRegex(navLabel)}\\s*$`, 'i') })
      .first();
  }
  if (!link || (await link.count()) === 0) return null;
  if (await link.isVisible().catch(() => false)) return link;
  await page
    .evaluate(
      ({ label, href }) => {
        const navEl = document.querySelector('nav[aria-label="Main"]');
        if (!navEl) return;
        const links = [...navEl.querySelectorAll('a[href]')];
        const target = href
          ? links.find((a) => a.getAttribute('href') === href)
          : links.find((a) => a.textContent?.trim().toLowerCase() === label?.toLowerCase());
        if (!target) return;
        const ul = target.closest('ul');
        if (!ul || ul.getAttribute('data-open') !== 'false') return;
        navEl.querySelector(`button[aria-controls="${ul.id}"]`)?.click();
      },
      { label: navLabel ?? null, href: navHref ?? null },
    )
    .catch(() => {});
  await page.waitForTimeout(400);
  return (await link.isVisible().catch(() => false)) ? link : null;
}

async function navTarget(page, spec) {
  if (spec.app === 'portal') {
    if (!spec.navHref && !spec.navLabel) return null;
    return pick(page, [
      () => (spec.navHref ? page.locator(`a[href="${spec.navHref}"]`).first() : null),
      () =>
        spec.navLabel
          ? page
              .getByRole('link', {
                name: new RegExp(`^\\s*${escapeRegex(spec.navLabel)}\\s*$`, 'i'),
              })
              .first()
          : null,
    ]);
  }
  if (!spec.navLabel && !spec.navHref) return null;
  const link = await revealSidebarLink(page, spec.navLabel, spec.navHref);
  return link;
}

async function buildGenericTargets(page, spec) {
  const targets = [];
  targets.push(
    await makeTarget(page, 'page-heading', 'Page header', [
      () => page.getByRole('heading', { level: 1 }).first(),
    ]),
  );
  const nav = await navTarget(page, spec);
  if (nav) {
    targets.push({
      id: 'sidebar-location',
      label: spec.app === 'portal' ? 'Portal navigation' : 'Sidebar location',
      locator: nav,
      arrow: 'right',
    });
  }
  targets.push(
    await makeTarget(page, 'filters-and-views', 'Search, filters and views', [
      () => page.getByRole('searchbox').first(),
      () => page.locator('main input[type="search"]').first(),
      () => page.locator('main [role="tablist"]').first(),
      () => page.locator('main button[aria-haspopup="listbox"]').first(),
    ]),
  );
  const hasRows =
    (await page
      .locator('main table tbody tr')
      .count()
      .catch(() => 0)) > 0;
  targets.push(
    await makeTarget(
      page,
      hasRows ? 'record-row' : 'list-state',
      hasRows ? 'Seeded list rows' : 'List or empty state',
      hasRows
        ? [() => page.locator('main table tbody tr').first()]
        : [
            () =>
              page
                .locator('main')
                .getByText(/No .*(yet|found|match)/i)
                .first(),
            () => page.locator('main table').first(),
          ],
    ),
  );
  targets.push(
    await makeTarget(page, 'primary-action', 'Primary action', [
      () =>
        page
          .locator('main')
          .getByRole('link', {
            name: /\b(New|Add|Create|Record|Load default chart|Download statement)\b/i,
          })
          .first(),
      () =>
        page
          .locator('main')
          .getByRole('button', {
            name: /\b(New|Add|Create|Record|Load default chart|Download statement)\b/i,
          })
          .first(),
    ]),
  );
  return optionalNumbering(compactTargets(targets), spec);
}

function optionalNumbering(targets, spec) {
  if (spec.numberTargets === false) return targets;
  return numberTargets(targets);
}

async function customTargetsFor(page, spec) {
  switch (spec.slug) {
    case 'portal/customer/v082-statement-overview':
      return numberTargets(
        compactTargets([
          await makeTarget(page, 'statement-heading', 'Statement page header', [
            () => page.getByRole('heading', { level: 1, name: /Statement/i }).first(),
          ]),
          await makeTarget(page, 'billing-tabs', 'Billing tabs', [
            () => page.getByRole('navigation', { name: /Billing/i }).first(),
            () => page.locator('a[href="/statement"]').first(),
            () => page.getByRole('link', { name: /Statement/i }).first(),
          ]),
          await makeTarget(page, 'from-date', 'From date', [
            () => page.getByRole('group', { name: 'From', exact: true }).first(),
            () => page.getByLabel('From', { exact: true }).first(),
          ]),
          await makeTarget(page, 'to-date', 'To date', [
            () => page.getByRole('group', { name: 'To', exact: true }).first(),
            () => page.getByLabel('To', { exact: true }).first(),
          ]),
          await makeTarget(page, 'download-statement', 'Download statement action', [
            () => page.getByRole('button', { name: /Download statement/i }).first(),
          ]),
        ]),
      );
    case 'workspace/settings/organisation/access-overview':
      return numberTargets(
        compactTargets([
          await makeTarget(page, 'access-heading', 'Access page header', [
            () => page.getByRole('heading', { level: 1, name: /Access/i }).first(),
          ]),
          await makeTarget(page, 'access-tabs', 'Access views', [
            () => page.locator('main [role="tablist"]').first(),
            () => page.locator('a[href="/settings/access"]').first(),
          ]),
          await makeTarget(page, 'first-area', 'First access area', [
            () => page.getByRole('button', { name: /Leads/i }).first(),
            () => page.locator('main section, main article, main li').first(),
          ]),
          await makeTarget(page, 'access-history', 'View history action', [
            () => page.getByRole('link', { name: /View history/i }).first(),
            () => page.getByRole('link', { name: /Check a person/i }).first(),
          ]),
        ]),
      );
    default:
      return null;
  }
}

async function runOverview(page, spec, opts, baseUrl) {
  await gotoAndSettle(page, `${baseUrl}${spec.path}`);
  if (typeof spec.before === 'function') {
    await spec.before({ page, spec });
    await page.waitForTimeout(600);
  }
  const custom = await customTargetsFor(page, spec);
  const targets = custom ?? (await buildGenericTargets(page, spec));
  if (targets.length === 0) {
    throw new Error(`No visible annotation targets found for ${spec.slug}`);
  }
  const anatomyShot = await captureAnnotatedShot(page, {
    outDir: opts.outDir,
    slug: spec.slug,
    stepId: 'overview',
    fullViewport: true,
    spotlightScrim: Boolean(spec.spotlightScrim),
    alt: spec.alt,
    caption: spec.caption,
    targets,
  });
  if (!opts.noAttach) {
    attachMediaToDoc(spec.slug, { anatomyShot, mediaStatus: 'screenshots' });
  }
  return { anatomyShot, targetCount: targets.length };
}

async function runPortalStatementWorkflow(env) {
  const { page, shot, clock, open, appBase } = env;
  const stepShots = {};
  await open('/statement', /Statement/i);
  clock.mark(1, 'Open Statement');

  const heading = await pick(page, [
    () => page.getByRole('heading', { level: 1, name: /Statement/i }).first(),
  ]);
  const statementTab = await pick(page, [
    () => page.getByRole('navigation', { name: /Billing/i }).first(),
    () => page.locator('a[href="/statement"]').first(),
    () => page.getByRole('link', { name: /Statement/i }).first(),
  ]);
  stepShots['open-statement'] = await shot('open-statement', {
    alt: 'Customer Portal Billing Statement page with the Statement tab and period form',
    caption: 'Open Billing, then Statement, to download your statement of account.',
    targets: compactTargets([
      await makeTarget(page, 'statement-heading', 'Statement heading', [() => heading]),
      await makeTarget(page, 'statement-tab', 'Statement in Billing tabs', [() => statementTab]),
    ]),
  });

  const from = await pick(page, [
    () => page.getByRole('group', { name: 'From', exact: true }).first(),
    () => page.getByLabel('From', { exact: true }).first(),
  ]);
  const to = await pick(page, [
    () => page.getByRole('group', { name: 'To', exact: true }).first(),
    () => page.getByLabel('To', { exact: true }).first(),
  ]);
  clock.mark(2, 'Choose the period');
  stepShots['choose-period'] = await shot('choose-period', {
    alt: 'Customer Portal statement period fields showing From and To dates in AD and BS',
    caption: 'Pick From and To dates; the period can be at most one year and ends by today.',
    targets: compactTargets([
      await makeTarget(page, 'from-date', 'From date', [() => from]),
      await makeTarget(page, 'to-date', 'To date', [() => to]),
    ]),
  });

  const downloadBtn = await pick(page, [
    () => page.getByRole('button', { name: /Download statement/i }).first(),
  ]);
  clock.mark(3, 'Download statement');
  stepShots['download'] = await shot('download', {
    alt: 'Customer Portal Download statement button on the Billing Statement page',
    caption: 'Select Download statement to generate the PDF for the chosen period.',
    targets: compactTargets([
      await makeTarget(
        page,
        'download-statement',
        'Download statement button',
        [() => downloadBtn],
        { arrow: 'top' },
      ),
    ]),
  });

  clock.mark(4, 'Open the downloaded PDF');
  if (downloadBtn) {
    await Promise.all([
      page.waitForEvent('download', { timeout: 15_000 }).catch(() => null),
      downloadBtn.click().catch(() => {}),
    ]);
    await page.waitForTimeout(700);
  }
  stepShots['check-file'] = await shot('check-file', {
    alt: 'Customer Portal Statement page after downloading the statement PDF',
    caption: 'Open the saved statement-{from}-{to}.pdf file from your browser downloads.',
    targets: compactTargets([
      await makeTarget(page, 'statement-file-heading', 'Statement page', [
        () => page.getByRole('heading', { level: 1, name: /Statement/i }).first(),
      ]),
      await makeTarget(page, 'download-again', 'Download statement button', [
        () => page.getByRole('button', { name: /Download statement/i }).first(),
      ]),
    ]),
  });
  await page.waitForTimeout(1000);
  void appBase;
  return { stepShots };
}

async function runStockAdjustmentWorkflow(env) {
  const { page, shot, clock, open } = env;
  const stepShots = {};
  await open('/inventory/adjustments/new', /New adjustment/i);
  clock.mark(1, 'Open New adjustment');

  const pageHeading = await pick(page, [
    () => page.getByRole('heading', { level: 1, name: /New adjustment/i }).first(),
  ]);
  const detailsPanel = await pick(page, [
    () => page.getByRole('heading', { name: /Adjustment details/i }).first(),
    () => page.getByText('Adjustment details', { exact: true }).first(),
  ]);
  stepShots['open-new-adjustment'] = await shot('open-new-adjustment', {
    alt: 'Business OS New adjustment form opened from Inventory Stock tasks',
    caption: 'Open Inventory > Stock tasks > Adjustments and choose New adjustment.',
    targets: compactTargets([
      await makeTarget(page, 'page-heading', 'New adjustment header', [() => pageHeading]),
      await makeTarget(page, 'details-panel', 'Adjustment details panel', [() => detailsPanel]),
    ]),
  });

  const reasonSelect = await pick(page, [
    () => page.locator('button[aria-haspopup="listbox"][aria-labelledby]').first(),
    () => page.getByText('Reason', { exact: true }).first(),
  ]);
  const warehouse = await pick(page, [
    () => page.getByRole('combobox', { name: /Warehouse/i }).first(),
    () => page.getByText('Warehouse', { exact: true }).first(),
  ]);
  const noteField = await pick(page, [() => page.locator('textarea[name="note"]').first()]);
  clock.mark(2, 'Fill adjustment details');
  stepShots['fill-adjustment-details'] = await shot('fill-adjustment-details', {
    alt: 'New adjustment form with Reason, Warehouse, Date and Note fields',
    caption: 'Choose the reason and warehouse, then add an optional date and note.',
    targets: compactTargets([
      await makeTarget(page, 'reason', 'Reason', [() => reasonSelect]),
      await makeTarget(page, 'warehouse', 'Warehouse', [() => warehouse]),
      await makeTarget(page, 'note', 'Note', [() => noteField]),
    ]),
  });

  const lineLegend = await pick(page, [
    () => page.locator('fieldset legend', { hasText: /^Line 1$/ }).first(),
    () => page.getByText('Line 1', { exact: true }).first(),
  ]);
  const itemPicker = await pick(page, [
    () => page.getByRole('combobox', { name: /^Item/i }).first(),
    () => page.getByRole('button', { name: /^Item/i }).first(),
    () => page.getByText('Item', { exact: true }).first(),
  ]);
  const locationPicker = await pick(page, [
    () => page.getByRole('combobox', { name: /Location/i }).first(),
    () => page.getByRole('button', { name: /Location/i }).first(),
    () => page.getByText('Location', { exact: true }).first(),
  ]);
  clock.mark(3, 'Add the item and location');
  stepShots['add-first-line'] = await shot('add-first-line', {
    alt: 'New adjustment Line 1 with Item and Location pickers',
    caption: 'Pick a stock item and its storage or quarantine location in Line 1.',
    targets: compactTargets([
      await makeTarget(page, 'line-1', 'Line 1', [() => lineLegend]),
      await makeTarget(page, 'line-item', 'Item picker', [() => itemPicker]),
      await makeTarget(page, 'line-location', 'Location picker', [() => locationPicker]),
    ]),
  });

  const quantity = await pick(page, [
    () => page.locator('input[name="lines.0.quantityDelta"]').first(),
    () => page.getByLabel(/Quantity change/i).first(),
    () => page.getByText('Quantity change', { exact: true }).first(),
  ]);
  const unitValue = await pick(page, [
    () =>
      page.locator('input[name="lines.0.unitValueNpr"], input[name="lines.0.valueNpr"]').first(),
    () => page.getByLabel(/Unit value/i).first(),
    () => page.getByText(/Unit value/i).first(),
  ]);
  clock.mark(4, 'Set quantity and value');
  stepShots['set-quantity-and-value'] = await shot('set-quantity-and-value', {
    alt: 'New adjustment line with Quantity change and Unit value fields',
    caption: 'Enter the quantity change; increases also need a unit value in NPR.',
    targets: compactTargets([
      await makeTarget(page, 'quantity-change', 'Quantity change', [() => quantity]),
      await makeTarget(page, 'unit-value', 'Unit value', [() => unitValue]),
    ]),
  });

  const addLineBtn = await pick(page, [
    () => page.getByRole('button', { name: /^Add line$/i }).first(),
  ]);
  const removeLineBtn = await pick(page, [
    () => page.getByRole('button', { name: /Remove line 1/i }).first(),
  ]);
  clock.mark(5, 'Add more lines');
  stepShots['add-more-lines'] = await shot('add-more-lines', {
    alt: 'Add line and Remove line controls on the New adjustment form',
    caption: 'Add up to 500 lines, or remove a line that is not needed.',
    targets: compactTargets([
      await makeTarget(page, 'add-line', 'Add line button', [() => addLineBtn]),
      await makeTarget(page, 'remove-line', 'Remove line 1', [() => removeLineBtn], {
        arrow: 'top',
      }),
    ]),
  });

  const saveBtn = await pick(page, [
    () => page.getByRole('button', { name: /^Save draft$/i }).first(),
  ]);
  clock.mark(6, 'Save draft');
  stepShots['save-draft'] = await shot('save-draft', {
    alt: 'Save draft button on the New adjustment form',
    caption: 'Save the draft; stock only moves after the adjustment is approved.',
    targets: compactTargets([
      await makeTarget(page, 'save-draft', 'Save draft button', [() => saveBtn]),
    ]),
  });

  await page.waitForTimeout(1000);
  return { stepShots };
}

async function runManualJournalWorkflow(env) {
  const { page, shot, clock, open } = env;
  const stepShots = {};
  await open('/accounting/manual-journals', /Manual journals/i);
  clock.mark(1, 'Open Manual journals');

  const listHeading = await pick(page, [
    () => page.getByRole('heading', { level: 1, name: /Manual journals/i }).first(),
  ]);
  const newBtn = await pick(page, [
    () => page.getByRole('link', { name: /New manual journal/i }).first(),
    () => page.getByRole('button', { name: /New manual journal/i }).first(),
  ]);
  stepShots['start-journal'] = await shot('start-journal', {
    alt: 'Business OS Manual journals list with the New manual journal action',
    caption: 'Open Finance > Ledger > Manual journals and choose New manual journal.',
    targets: compactTargets([
      await makeTarget(page, 'manual-journals-heading', 'Manual journals header', [
        () => listHeading,
      ]),
      await makeTarget(page, 'new-manual-journal', 'New manual journal action', [() => newBtn], {
        arrow: 'left',
      }),
    ]),
  });

  if (newBtn) {
    await moveCursorAndClick(page, newBtn, { hoverMs: 250, dwellMs: 150 }).catch(() => {});
  }
  await page
    .waitForURL(/\/accounting\/manual-journals\/new/, { timeout: 15_000 })
    .catch(async () => {
      await open('/accounting/manual-journals/new', /New manual journal/i);
    });
  await settlePage(page);
  clock.mark(2, 'Fill journal details');

  const newHeading = await pick(page, [
    () => page.getByRole('heading', { level: 1, name: /New manual journal/i }).first(),
  ]);
  const kindSelect = await pick(page, [
    () =>
      page
        .locator('input[name="kind"]')
        .locator('xpath=..')
        .locator('button[aria-haspopup="listbox"]')
        .first(),
    () => page.getByLabel('Kind', { exact: true }).first(),
  ]);
  const journalDate = await pick(page, [
    () => page.getByRole('group', { name: /Journal date/i }).first(),
    () => page.getByText('Journal date', { exact: true }).first(),
  ]);
  const memo = await pick(page, [
    () => page.locator('textarea[name="memo"]').first(),
    () => page.getByLabel('Memo', { exact: true }).first(),
  ]);
  stepShots['fill-journal-details'] = await shot('fill-journal-details', {
    alt: 'New manual journal form with Kind, Journal date and Memo fields',
    caption: 'Choose the kind, journal date and a clear memo for the adjustment.',
    targets: compactTargets([
      await makeTarget(page, 'journal-heading', 'New manual journal header', [() => newHeading]),
      await makeTarget(page, 'journal-kind', 'Kind', [() => kindSelect]),
      await makeTarget(page, 'journal-date', 'Journal date', [() => journalDate]),
      await makeTarget(page, 'journal-memo', 'Memo', [() => memo]),
    ]),
  });

  const line1 = await pick(page, [
    () =>
      page
        .locator('fieldset')
        .filter({ hasText: /^Line 1/ })
        .first(),
    () => page.locator('fieldset legend', { hasText: /^Line 1$/ }).first(),
  ]);
  const line1Account = await pick(page, [
    () => page.getByRole('combobox', { name: /Account/i }).first(),
    () => page.getByText('Account', { exact: true }).first(),
  ]);
  const line1Amount = await pick(page, [
    () => page.locator('input[name="line:0:amount"]').first(),
    () => page.getByLabel('Amount', { exact: true }).first(),
  ]);
  clock.mark(3, 'Add balanced lines');
  stepShots['add-lines'] = await shot('add-lines', {
    alt: 'Manual journal lines with Account, Debit or credit, Currency and Amount fields',
    caption: 'Add at least two lines with accounts and amounts that balance.',
    targets: compactTargets([
      await makeTarget(page, 'line-1', 'Line 1', [() => line1]),
      await makeTarget(page, 'line-1-account', 'Account picker', [() => line1Account]),
      await makeTarget(page, 'line-1-amount', 'Amount field', [() => line1Amount]),
    ]),
  });

  const totals = await pick(page, [
    () =>
      page
        .getByText(/Difference/i)
        .first()
        .locator('xpath=..'),
    () => page.getByText(/Difference/i).first(),
  ]);
  clock.mark(4, 'Check totals');
  stepShots['check-totals'] = await shot('check-totals', {
    alt: 'Manual journal totals strip showing Debit, Credit and Difference in NPR',
    caption: 'Keep adding lines until the Difference shows 0.00 NPR.',
    targets: compactTargets([
      await makeTarget(page, 'journal-totals', 'Debit, Credit and Difference totals', [
        () => totals,
      ]),
    ]),
  });

  const saveBtn = await pick(page, [
    () => page.getByRole('button', { name: /^Save draft$/i }).first(),
  ]);
  clock.mark(5, 'Save draft');
  stepShots['save-draft'] = await shot('save-draft', {
    alt: 'Save draft button on the New manual journal form',
    caption: 'Select Save draft to open the draft journal where it can still be edited.',
    targets: compactTargets([
      await makeTarget(page, 'save-draft', 'Save draft button', [() => saveBtn]),
    ]),
  });
  await page.waitForTimeout(1000);
  return { stepShots };
}

function overview(spec) {
  return {
    kind: 'overview',
    ...spec,
  };
}

function workflow(spec) {
  return {
    kind: 'workflow',
    ...spec,
  };
}

const WAVE_B = [
  // Lane 1: CRM, Sales and Customer Portal
  overview({
    lane: 1,
    slug: 'workspace/crm/customers/overview',
    app: 'workspace',
    role: 'sales',
    path: '/customers',
    navLabel: 'Customers',
    navHref: '/customers',
    alt: 'Business OS Customers overview showing the sidebar, search and filters, seeded Nepal organizations, and the create action',
    caption: 'Organizations list with Nepal PAN numbers, relationship badges and account owners.',
  }),
  overview({
    lane: 1,
    slug: 'workspace/crm/leads/overview',
    app: 'workspace',
    role: 'sales',
    path: '/leads',
    navLabel: 'Leads',
    navHref: '/leads',
    alt: 'Business OS Leads overview showing the sidebar, search and stage filters, seeded leads, and Add lead action',
    caption: 'Leads list and board show owner, stage, estimated NPR value and next follow-up.',
  }),
  overview({
    lane: 1,
    slug: 'workspace/crm/opportunities/overview',
    app: 'workspace',
    role: 'sales',
    path: '/opportunities',
    navLabel: 'Opportunities',
    navHref: '/opportunities',
    alt: 'Business OS Opportunities overview with pipeline summary cards, filters, and the seeded solar opportunity',
    caption: 'Track qualified opportunities by stage, owner and expected NPR value through to Won.',
  }),
  overview({
    lane: 1,
    slug: 'workspace/sales/receivables-aging',
    app: 'workspace',
    role: 'accountant',
    path: '/receivables/aging',
    navLabel: 'Receivables',
    navHref: '/receivables/aging',
    alt: 'Business OS Receivables aging page showing aging tabs, customer and currency filters, and open balances',
    caption: 'Receivables aging groups open invoices by customer and days past due as of today.',
  }),
  overview({
    lane: 1,
    slug: 'workspace/sales/payments',
    app: 'workspace',
    role: 'accountant',
    path: '/payments',
    navLabel: 'Payments',
    navHref: '/payments',
    alt: 'Business OS Payments page showing summary cards, status and method filters, and Record payment action',
    caption:
      'Review customer receipts, vendor payments and employee payouts; record and allocate payments here.',
  }),
  overview({
    lane: 1,
    slug: 'portal/customer/v082-contracts-overview',
    app: 'portal',
    role: 'customer_admin',
    path: '/contracts',
    navLabel: 'Contracts',
    navHref: '/contracts',
    alt: 'Customer Portal Contracts page showing the contracts table or empty state and portal navigation',
    caption:
      'Contracts sent to your company for signature appear here with status and sent and signed dates.',
  }),
  overview({
    lane: 1,
    slug: 'portal/customer/v082-statement-overview',
    app: 'portal',
    role: 'customer_admin',
    path: '/statement',
    navLabel: 'Statement',
    navHref: '/statement',
    alt: 'Customer Portal Statement page showing Billing tabs, From and To dates, and Download statement action',
    caption: 'Download your statement of account for a period; dates show both AD and BS.',
  }),
  workflow({
    lane: 1,
    slug: 'portal/customer/v082-download-a-statement',
    app: 'portal',
    role: 'customer_admin',
    path: '/statement',
    caption: 'Download a statement of account in the Customer Portal - no audio.',
    journey: runPortalStatementWorkflow,
  }),

  // Lane 2: Purchasing, Inventory and Projects
  overview({
    lane: 2,
    slug: 'workspace/purchasing/vendors/overview',
    app: 'workspace',
    role: 'procurement',
    path: '/vendors',
    navLabel: 'Vendors',
    navHref: '/vendors',
    alt: 'Business OS Vendors overview showing status and kind filters, seeded Nepal vendors, and Add vendor action',
    caption: 'Vendor profiles, PAN details, KYB status and approved vendors ready for sourcing.',
  }),
  overview({
    lane: 2,
    slug: 'workspace/purchasing/purchase-requests/overview',
    app: 'workspace',
    role: 'procurement',
    path: '/procurement/requests',
    navLabel: 'Purchase requests',
    navHref: '/procurement/requests',
    alt: 'Business OS Purchase requests overview with status filters, count cards, the seeded request, and New purchase request action',
    caption:
      'Purchase requests move from draft through department approval to sourcing and PO issue.',
  }),
  overview({
    lane: 2,
    slug: 'workspace/purchasing/rfqs/overview',
    app: 'workspace',
    role: 'procurement',
    path: '/procurement/rfqs',
    navLabel: 'RFQs',
    navHref: '/procurement/rfqs',
    alt: 'Business OS Requests for quotation overview showing status filters, summary cards, the seeded RFQ, and New RFQ action',
    caption: 'Open an RFQ to record vendor quotations, compare them and recommend a winner.',
  }),
  overview({
    lane: 2,
    slug: 'workspace/purchasing/purchase-orders/overview',
    app: 'workspace',
    role: 'procurement',
    path: '/procurement/orders',
    navLabel: 'Purchase orders',
    navHref: '/procurement/orders',
    alt: 'Business OS Purchase orders overview showing summary cards, status filters, and purchase order list',
    caption:
      'Approved purchase orders are issued once and every later change becomes a new version.',
  }),
  overview({
    lane: 2,
    slug: 'workspace/inventory/v082/delivery-orders',
    app: 'workspace',
    role: 'warehouse',
    path: '/inventory/deliveries',
    navLabel: 'Delivery orders',
    navHref: '/inventory/deliveries',
    alt: 'Business OS Delivery orders overview showing status and warehouse filters, list or empty state, and New delivery order action',
    caption:
      'Delivery orders reserve, dispatch and record goods handed over against confirmed sales orders.',
  }),
  overview({
    lane: 2,
    slug: 'workspace/inventory/v082/stock-adjustments',
    app: 'workspace',
    role: 'warehouse',
    path: '/inventory/adjustments',
    navLabel: 'Stock tasks',
    navHref: '/inventory/adjustments',
    alt: 'Business OS Stock tasks Adjustments tab showing status filters, summary cards, and adjustment list',
    caption:
      'Stock adjustments record damage, loss, found stock and opening balances with approval before stock moves.',
  }),
  overview({
    lane: 2,
    slug: 'workspace/projects/projects-overview',
    app: 'workspace',
    role: 'pmo',
    path: '/projects',
    navLabel: 'Projects',
    navHref: '/projects',
    alt: 'Business OS Projects overview showing status and manager filters, the seeded project, and Create Project action',
    caption: 'Track project delivery, plans, budgets and status from draft through closure.',
  }),
  workflow({
    lane: 2,
    slug: 'workspace/inventory/v082/how-to-create-a-stock-adjustment',
    app: 'workspace',
    role: 'accountant',
    path: '/inventory/adjustments/new',
    caption: 'Create a stock adjustment in Business OS Inventory - no audio.',
    journey: runStockAdjustmentWorkflow,
  }),

  // Lane 3: Finance, Accounting, People, Payroll and Settings
  overview({
    lane: 3,
    slug: 'workspace/finance/accounting/overview',
    app: 'workspace',
    role: 'finance',
    path: '/accounting/books',
    navLabel: 'Ledger',
    navHref: '/accounting/journals',
    alt: 'Business OS Accounting Books page showing the ledger hub tabs, books state, start date and sign-off checklist',
    caption:
      'Books move from Setup to Trial to Live; statements warn until live and reviewed by an accountant.',
  }),
  overview({
    lane: 3,
    slug: 'workspace/finance/accounting/financial-statements-overview',
    app: 'workspace',
    role: 'finance',
    path: '/accounting/reports',
    navLabel: 'Ledger',
    navHref: '/accounting/journals',
    alt: 'Business OS Financial statements hub showing Profit and loss, Balance sheet, Cash flow and Project profitability cards',
    caption:
      'Open profit and loss, balance sheet, cash flow and project profitability from one hub.',
  }),
  overview({
    lane: 3,
    slug: 'workspace/finance/v082-assets-expenses/fixed-assets-overview',
    app: 'workspace',
    role: 'finance',
    path: '/assets',
    navLabel: 'Assets',
    navHref: '/assets',
    alt: 'Business OS Fixed assets overview showing asset classes, depreciation tabs, filters, and Add asset action',
    caption: 'Track acquired assets, assignment, depreciation runs and disposal from one register.',
  }),
  overview({
    lane: 3,
    slug: 'workspace/people/payroll/payroll-runs-overview',
    app: 'workspace',
    role: 'hrhead',
    path: '/payroll/runs',
    navLabel: 'Payroll',
    navHref: '/payroll-inputs',
    alt: 'Business OS Payroll runs overview showing Payroll hub tabs, run list or empty state, and run actions',
    caption:
      'Prepare, calculate, submit, approve and publish payroll runs while trial runs stay isolated.',
  }),
  overview({
    lane: 3,
    slug: 'workspace/people/v082/attendance-overview',
    app: 'workspace',
    role: 'hrhead',
    path: '/attendance',
    navLabel: 'Attendance',
    navHref: '/attendance',
    before: async ({ page }) => {
      const all = await pick(page, [
        () => page.getByRole('tab', { name: /^All$/i }).first(),
        () => page.getByRole('link', { name: /^All$/i }).first(),
        () => page.getByRole('button', { name: /^All$/i }).first(),
      ]);
      if (all) {
        await all.click().catch(() => {});
        await page.waitForTimeout(700);
      }
    },
    alt: 'Business OS Attendance overview showing Mine, All and Corrections tabs and the team attendance view',
    caption:
      'Attendance brings daily check-in and check-out, corrections and imports together by person and period.',
  }),
  overview({
    lane: 3,
    slug: 'workspace/settings/v082/posting-rules-overview',
    app: 'workspace',
    role: 'founder',
    path: '/settings/posting-rules',
    navLabel: 'Settings',
    navHref: '/settings',
    spotlightScrim: true,
    alt: 'Business OS Settings Posting rules page showing rule sets, the default rules action, and rule set table',
    caption: 'Posting rules decide which accounts each kind of document posts to.',
  }),
  overview({
    lane: 3,
    slug: 'workspace/settings/organisation/access-overview',
    app: 'workspace',
    role: 'founder',
    path: '/settings/access',
    navLabel: 'Settings',
    navHref: '/settings',
    spotlightScrim: true,
    alt: 'Business OS Settings Access page showing By area, By role and Check a person views with area permission cards',
    caption: 'Access controls who can see each area of the business and who can hand work to whom.',
  }),
  workflow({
    lane: 3,
    slug: 'workspace/finance/accounting/how-to-create-a-manual-journal',
    app: 'workspace',
    role: 'finance',
    path: '/accounting/manual-journals/new',
    caption: 'Create a manual journal in Business OS Accounting - no audio.',
    journey: runManualJournalWorkflow,
  }),
];

async function runOne(browser, spec, opts, authCache) {
  const baseUrl = spec.app === 'portal' ? opts.portalUrl : opts.baseUrl;
  const authPath = await ensureAuthState(browser, baseUrl, spec.role, authCache);
  const rawDir =
    spec.kind === 'workflow' ? fs.mkdtempSync(path.join(os.tmpdir(), 'bos-media-raw-')) : null;
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    colorScheme: 'light',
    reducedMotion: 'no-preference',
    locale: 'en-US',
    timezoneId: 'Asia/Kathmandu',
    ignoreHTTPSErrors: baseUrl.startsWith('https:'),
    storageState: authPath,
    ...(rawDir ? { recordVideo: { dir: rawDir, size: VIEWPORT } } : {}),
  });
  const videoT0 = Date.now();
  const page = await context.newPage();
  await injectAmberCursor(page);
  await hideShadowDevPill(page);

  try {
    if (spec.kind === 'overview') {
      const result = await runOverview(page, spec, opts, baseUrl);
      await page.close();
      await context.close();
      return { shot: result.anatomyShot, targetCount: result.targetCount };
    }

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
      appBase: baseUrl,
      slug: spec.slug,
      outDir: opts.outDir,
      clock,
      open: async (pathname, headingRe) => {
        await gotoAndSettle(page, `${baseUrl}${pathname}`);
        if (headingRe) {
          await page
            .getByRole('heading', { level: 1 })
            .filter({ hasText: headingRe })
            .first()
            .waitFor({ state: 'visible', timeout: 15_000 })
            .catch(() => {});
        }
        await page.waitForTimeout(350);
        markReady();
      },
      shot: (stepId, shotOpts) =>
        captureAnnotatedShot(page, {
          outDir: opts.outDir,
          slug: spec.slug,
          stepId,
          ...shotOpts,
        }),
    };

    const out = await spec.journey(env);
    const stepShots = out?.stepShots ?? {};
    const video = page.video();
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
    if (!opts.noAttach) {
      attachMediaToDoc(spec.slug, {
        demo,
        stepShots,
        mediaStatus: 'full-media',
      });
    }
    return { demo, stepShots };
  } catch (err) {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
    throw err;
  } finally {
    if (rawDir) fs.rmSync(rawDir, { recursive: true, force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const laneSpecs = opts.lane === null ? WAVE_B : WAVE_B.filter((spec) => spec.lane === opts.lane);
  const selected = opts.only
    ? laneSpecs.filter(
        (spec) => opts.only.includes(spec.slug) || opts.only.includes(spec.slug.split('/').pop()),
      )
    : laneSpecs;
  if (selected.length === 0) {
    console.error(
      `No Wave B slugs matched${opts.lane !== null ? ` lane ${opts.lane}` : ''}${opts.only ? ` --only ${opts.only.join(', ')}` : ''}`,
    );
    console.error(`Known slugs:\n${laneSpecs.map((spec) => `- ${spec.slug}`).join('\n')}`);
    process.exit(1);
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  const browser = await launchBrowser({ headed: opts.headed });
  const authCache = new Map();
  const failures = [];
  try {
    for (const spec of selected) {
      const started = Date.now();
      console.log(`\n> ${spec.slug} (lane ${spec.lane}, ${spec.app}, ${spec.role}, ${spec.kind})`);
      try {
        const result = await runOne(browser, spec, opts, authCache);
        if (spec.kind === 'overview') {
          console.log(
            `  OK anatomy shot (${result.targetCount} annotation(s)) in ${((Date.now() - started) / 1000).toFixed(1)}s`,
          );
        } else {
          const shots = Object.keys(result.stepShots ?? {}).length;
          console.log(
            `  OK clip ${result.demo?.durationSec ?? '?'}s, ${shots} step shot(s) in ${((Date.now() - started) / 1000).toFixed(1)}s`,
          );
        }
      } catch (err) {
        failures.push({ slug: spec.slug, error: err });
        console.error(`  FAIL ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  console.log(
    `\nWave B${opts.lane !== null ? ` lane ${opts.lane}` : ''} complete: ${selected.length - failures.length}/${selected.length} slugs captured.`,
  );
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`- ${failure.slug}: ${failure.error?.message ?? failure.error}`);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
