/* global document, window, getComputedStyle, MutationObserver */
import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(__dirname, '../../../..');
export const DOCS_CONTENT_DIR = path.resolve(__dirname, '../../content');
export const DEFAULT_MEDIA_DIR = path.resolve(__dirname, '../../.data/media');
export const PERSONAS_FILE = path.join(REPO_ROOT, '.dev/personas.json');

const VIEWPORT = { width: 1280, height: 800 };
const TOTP_PERIOD_S = 30;
const TOTP_MIN_REMAINING_S = 3;

export function mediaUrl(slug, file) {
  const cleanSlug = String(slug).replace(/^\/+|\/+$/g, '');
  return `/api/docs-media/${cleanSlug}/${file}`;
}

function sanitizeSlug(slug) {
  const clean = String(slug)
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '');
  if (!clean || clean.includes('..') || clean.includes('\0')) {
    throw new Error(`Invalid docs slug: "${slug}"`);
  }
  return clean;
}

export async function loadPlaywright() {
  const errors = [];
  const workspaceRequire = createRequire(path.join(REPO_ROOT, 'apps/workspace/package.json'));
  const candidates = [
    () => workspaceRequire.resolve('playwright'),
    () => workspaceRequire.resolve('playwright-core'),
    () => workspaceRequire.resolve('@playwright/test'),
    () => createRequire(path.join(REPO_ROOT, 'package.json')).resolve('@playwright/test'),
  ];
  for (const resolve of candidates) {
    try {
      const resolved = resolve();
      const mod = await import(pathToFileURL(resolved).href);
      const chromium = mod.chromium ?? mod.default?.chromium;
      if (chromium) return { chromium };
      errors.push(`no chromium export from ${resolved}`);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  for (const name of ['playwright', 'playwright-core', '@playwright/test']) {
    try {
      const mod = await import(name);
      const chromium = mod.chromium ?? mod.default?.chromium;
      if (chromium) return { chromium };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  throw new Error(`Playwright is not resolvable. Run pnpm install. Details: ${errors.join(' | ')}`);
}

export async function launchBrowser(options = {}) {
  const { chromium } = await loadPlaywright();
  const headless = options.headed === true ? false : options.headless !== false;
  return chromium.launch({
    headless,
    args: ['--disable-quic'],
  });
}

export function personaForRole(role, personasFile = PERSONAS_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(personasFile, 'utf8');
  } catch {
    throw new Error(
      `Cannot read ${personasFile}. Run \`pnpm seed\` against the running stack first.`,
    );
  }
  const personas = JSON.parse(raw);
  const byKey = personas.find((p) => p.key === role);
  if (byKey) return byKey;
  const byRole = personas.find((p) => p.role === role);
  if (byRole) return byRole;
  throw new Error(
    `No persona for role "${role}" in ${personasFile}. Available keys: ${personas.map((p) => p.key).join(', ')}`,
  );
}

function base32Decode(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = input.replace(/\s+/g, '').replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const idx = alphabet.indexOf(char);
    if (idx < 0) throw new Error(`Invalid base32 character: ${char}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function totpCode(secret, nowMs = Date.now()) {
  const key = base32Decode(secret);
  const counter = Math.floor(nowMs / 1000 / TOTP_PERIOD_S);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', key).update(buf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

function secondsLeftInTotpWindow(nowMs = Date.now()) {
  return TOTP_PERIOD_S - ((nowMs / 1000) % TOTP_PERIOD_S);
}

function totpStateDir() {
  return process.env.BOS_E2E_TOTP_STATE_DIR ?? path.join(REPO_ROOT, '.dev/totp-windows');
}

function claimTotpWindow(secret, window) {
  const dir = totpStateDir();
  fs.mkdirSync(dir, { recursive: true });
  const hash = createHash('sha256').update(secret).digest('hex').slice(0, 32);
  try {
    const fd = fs.openSync(path.join(dir, `${hash}-${window}.txt`), 'wx');
    fs.writeSync(fd, `${window}\n`);
    fs.closeSync(fd);
    return true;
  } catch (err) {
    if (err && err.code === 'EEXIST') return false;
    throw err;
  }
}

async function freshTotpCode(secret, page) {
  const normalized = secret.replace(/\s+/g, '').toUpperCase();
  if (secondsLeftInTotpWindow() < TOTP_MIN_REMAINING_S) {
    await page.waitForTimeout(Math.ceil(secondsLeftInTotpWindow() * 1000) + 250);
  }
  let window = Math.floor(Date.now() / 1000 / TOTP_PERIOD_S);
  while (!claimTotpWindow(normalized, window)) {
    await page.waitForTimeout(Math.ceil(secondsLeftInTotpWindow() * 1000) + 250);
    window = Math.floor(Date.now() / 1000 / TOTP_PERIOD_S);
  }
  return totpCode(normalized);
}

const loginName = (page) =>
  page.getByLabel(
    /^\s*(login ?name|username(?: or (?:email|phone number))?|email or username)\s*$/i,
  );
const passwordField = (page) => page.getByLabel(/^\s*password\s*$/i);
const continueButton = (page) => page.getByRole('button', { name: /^\s*continue\s*$/i });

async function submitCredential(page, field, value) {
  const submit = continueButton(page);
  const deadline = Date.now() + 10_000;
  for (;;) {
    await field.clear().catch(() => {});
    await field.fill(value).catch(() => {});
    if (await submit.isEnabled().catch(() => false)) break;
    if (Date.now() > deadline) throw new Error('ZITADEL continue button stayed disabled');
    await page.waitForTimeout(150);
  }
  await submit.click();
}

async function findOtpInput(page) {
  const declared = page
    .locator('input[autocomplete="one-time-code"], input[name*="code" i], input[id*="code" i]')
    .filter({ visible: true })
    .first();
  if ((await declared.count()) > 0 && (await declared.isVisible())) return declared;
  if (
    (await loginName(page)
      .isVisible()
      .catch(() => false)) ||
    (await passwordField(page)
      .isVisible()
      .catch(() => false))
  ) {
    return null;
  }
  const prompt = page
    .getByRole('heading', { name: /authenticator|one-time|verify|2-factor|two-factor/i })
    .or(page.getByText(/authenticator|one-time|verify|2-factor|two-factor/i))
    .first();
  if (!(await prompt.isVisible().catch(() => false))) return null;
  const inputs = page.locator(
    'input:not([type="hidden"]):not([type="password"]):not([type="checkbox"]):not([type="radio"])',
  );
  const visible = await inputs.filter({ visible: true }).all();
  return visible.length === 1 ? visible[0] : null;
}

async function submitOtp(page, input, code) {
  const autoSubmits = (await input.getAttribute('data-input-otp')) !== null;
  await input.fill(code);
  if (autoSubmits) return;
  const submit = page
    .getByRole('button', {
      name: /^\s*(continue|verify and continue|verify|submit|next|authenticate)\s*$/i,
    })
    .first();
  if ((await submit.count()) > 0 && (await submit.isVisible())) await submit.click();
  else await input.press('Enter');
}

export async function loginDevAccount(page, baseUrl, role, options = {}) {
  const who = personaForRole(role, options.personasFile ?? PERSONAS_FILE);
  const origin = new URL(baseUrl).origin;
  const base = baseUrl.replace(/\/+$/, '');
  await page.goto(
    `${base}/auth/login?login_hint=${encodeURIComponent(who.username)}&returnTo=${encodeURIComponent(options.returnTo ?? '/')}`,
    { waitUntil: 'domcontentloaded' },
  );

  let passwordSubmitted = false;
  let passwordRetried = false;
  let otpDone = false;
  let chooserClicked = false;
  let loginNameSubmitted = false;
  const deadline = Date.now() + (options.timeoutMs ?? 90_000);

  for (;;) {
    const url = new URL(page.url());
    if (url.origin === origin && !/^\/auth\/(login|callback|logout|error)/.test(url.pathname)) {
      return who;
    }
    if (url.pathname === '/auth/error') {
      throw new Error(`Sign-in for "${who.key}" ended on /auth/error`);
    }

    if (!chooserClicked) {
      const chooser = page.getByRole('heading', {
        name: /^(Accounts|Choose an account)$/i,
        level: 1,
      });
      const chooserVisible = await chooser.isVisible().catch(() => false);
      if (chooserVisible) {
        const remembered = page.getByRole('button').filter({ hasText: who.username });
        if (
          (await remembered.count()) > 0 &&
          (await remembered
            .first()
            .isVisible()
            .catch(() => false))
        ) {
          await remembered
            .first()
            .click()
            .catch(() => {});
          chooserClicked = true;
        } else {
          const another = page
            .getByRole('button', { name: /use another|another account|add account/i })
            .first();
          if ((await another.count()) > 0) {
            await another.click().catch(() => {});
            chooserClicked = true;
          }
        }
      }
    }

    const login = loginName(page);
    if (!loginNameSubmitted && (await login.isVisible().catch(() => false))) {
      await submitCredential(page, login, who.username);
      loginNameSubmitted = true;
      await page.waitForTimeout(300);
      continue;
    }

    const pass = passwordField(page);
    if (!otpDone && (await pass.isVisible().catch(() => false))) {
      const wrong = await page
        .getByText('Could not verify password', { exact: true })
        .isVisible()
        .catch(() => false);
      if (!passwordSubmitted || (wrong && !passwordRetried)) {
        if (wrong) passwordRetried = true;
        await submitCredential(page, pass, who.password);
        passwordSubmitted = true;
        await page.waitForTimeout(800);
        continue;
      }
    }

    if (!otpDone) {
      const input = await findOtpInput(page);
      if (input) {
        if (!who.totpSecret) {
          throw new Error(
            `Persona "${who.key}" has no totpSecret in ${options.personasFile ?? PERSONAS_FILE}`,
          );
        }
        const code = await freshTotpCode(who.totpSecret, page);
        await submitOtp(page, input, code);
        otpDone = true;
        await page.waitForTimeout(400);
        continue;
      }
      const setup = page.getByRole('heading', {
        name: /(set ?up|register|add|configure|enable)\b.{0,40}(authenticator|2-factor|two-factor|second factor|multi-factor|mfa)/i,
      });
      if (await setup.isVisible().catch(() => false)) {
        throw new Error(`Persona "${who.key}" has no TOTP registered with ZITADEL; run pnpm seed.`);
      }
    }

    if (Date.now() > deadline) {
      throw new Error(
        `Sign-in for "${who.key}" did not reach ${origin} in time (last path ${page.url()})`,
      );
    }
    await page.waitForTimeout(250);
  }
}

export async function injectAmberCursor(page) {
  await page.addInitScript(() => {
    const install = () => {
      if (document.getElementById('__bos-docs-cursor')) return;
      const el = document.createElement('div');
      el.id = '__bos-docs-cursor';
      el.style.cssText = [
        'position:fixed',
        'top:0',
        'left:0',
        'width:20px',
        'height:20px',
        'margin:-10px 0 0 -10px',
        'border-radius:9999px',
        'background:rgba(217,119,6,0.22)',
        'border:2.5px solid #d97706',
        'box-shadow:0 0 0 2px #ffffff, 0 2px 6px rgba(15,23,42,0.25)',
        'pointer-events:none',
        'z-index:2147483647',
        'transform:translate3d(-100px,-100px,0)',
        'transition:transform 0ms linear',
      ].join(';');
      document.body.appendChild(el);
      window.__bosCursorPos = { x: 640, y: 400 };
    };
    const hideDevPill = () => {
      if (document.getElementById('__bos-docs-hide-dev-pill')) return;
      const st = document.createElement('style');
      st.id = '__bos-docs-hide-dev-pill';
      st.textContent = [
        '[data-bos-dev-pill], [data-dev-switcher], aside[aria-label*="Dev" i], button[aria-label*="Dev persona" i], button[aria-label*="Switch persona" i] { display: none !important; visibility: hidden !important; }',
      ].join('\n');
      (document.head || document.documentElement).appendChild(st);
      // Also hide any floating bottom-left "Dev" button pill rendered by dev-accounts
      const scrub = () => {
        for (const btn of document.querySelectorAll('button, a')) {
          if (btn.textContent?.trim() === 'Dev') {
            const cs = getComputedStyle(btn);
            if (
              cs.position === 'fixed' ||
              cs.position === 'sticky' ||
              (btn.parentElement && getComputedStyle(btn.parentElement).position === 'fixed')
            ) {
              (btn.parentElement && getComputedStyle(btn.parentElement).position === 'fixed'
                ? btn.parentElement
                : btn
              ).style.setProperty('display', 'none', 'important');
            }
          }
        }
      };
      scrub();
      new MutationObserver(scrub).observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    };
    if (document.readyState === 'loading') {
      window.addEventListener(
        'DOMContentLoaded',
        () => {
          install();
          hideDevPill();
        },
        { once: true },
      );
    } else {
      install();
      hideDevPill();
    }
  });
}

async function ensureCursorInstalled(page) {
  const has = await page
    .evaluate(() => Boolean(document.getElementById('__bos-docs-cursor')))
    .catch(() => false);
  if (has) return;
  await page.evaluate(() => {
    if (document.getElementById('__bos-docs-cursor') || !document.body) return;
    const el = document.createElement('div');
    el.id = '__bos-docs-cursor';
    el.style.cssText = [
      'position:fixed',
      'top:0',
      'left:0',
      'width:20px',
      'height:20px',
      'margin:-10px 0 0 -10px',
      'border-radius:9999px',
      'background:rgba(217,119,6,0.22)',
      'border:2.5px solid #d97706',
      'box-shadow:0 0 0 2px #ffffff, 0 2px 6px rgba(15,23,42,0.25)',
      'pointer-events:none',
      'z-index:2147483647',
      'transform:translate3d(-100px,-100px,0)',
      'transition:transform 0ms linear',
    ].join(';');
    document.body.appendChild(el);
    window.__bosCursorPos = { x: 640, y: 400 };
  });
}

async function moveCursorToBox(page, box, options = {}) {
  const hoverMs = options.hoverMs ?? 350;
  const click = options.click === true;
  const dwellMs = options.dwellMs ?? 250;
  await ensureCursorInstalled(page);

  const endX = box.x + box.width / 2;
  const endY = box.y + box.height / 2;
  const start = await page
    .evaluate(() => window.__bosCursorPos || { x: 640, y: 400 })
    .catch(() => ({ x: 640, y: 400 }));
  const startX = start.x;
  const startY = start.y;
  const dist = Math.hypot(endX - startX, endY - startY);
  const durationMs = options.travelMs ?? (dist < 300 ? 320 : 520);
  const steps = Math.max(12, Math.round(durationMs / 16));
  const midX = (startX + endX) / 2;
  const midY = (startY + endY) / 2 - Math.min(48, dist * 0.14);

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const x = (1 - e) * (1 - e) * startX + 2 * (1 - e) * e * midX + e * e * endX;
    const y = (1 - e) * (1 - e) * startY + 2 * (1 - e) * e * midY + e * e * endY;
    await page.mouse.move(x, y);
    await page.evaluate(
      ([px, py]) => {
        const c = document.getElementById('__bos-docs-cursor');
        if (c) c.style.transform = `translate3d(${px}px, ${py}px, 0)`;
        window.__bosCursorPos = { x: px, y: py };
      },
      [x, y],
    );
    await page.waitForTimeout(16);
  }

  await page.waitForTimeout(hoverMs);
  if (!click) return;

  const ripplePoint = { x: endX, y: endY };
  await page.evaluate(
    ([px, py]) => {
      const c = document.getElementById('__bos-docs-cursor');
      if (c) c.style.background = 'rgba(217,119,6,0.55)';
      const r = document.createElement('div');
      r.id = '__bos-docs-ripple';
      r.style.cssText = [
        'position:fixed',
        `top:${py - 14}px`,
        `left:${px - 14}px`,
        'width:28px',
        'height:28px',
        'border-radius:9999px',
        'border:2px solid rgba(217,119,6,0.7)',
        'background:rgba(217,119,6,0.14)',
        'pointer-events:none',
        'z-index:2147483646',
      ].join(';');
      document.body.appendChild(r);
    },
    [ripplePoint.x, ripplePoint.y],
  );

  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
  await page.waitForTimeout(Math.max(0, dwellMs - 90));
  await page.evaluate(() => {
    const c = document.getElementById('__bos-docs-cursor');
    if (c) c.style.background = 'rgba(217,119,6,0.22)';
    document.getElementById('__bos-docs-ripple')?.remove();
  });
}

export async function moveCursorTo(page, locator, options = {}) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(150);
  const box = await locator.boundingBox();
  if (!box) throw new Error('Target element has no boundingBox');
  await moveCursorToBox(page, box, { ...options, click: false });
}

export async function moveCursorAndClick(page, locator, options = {}) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(200);
  const box = await locator.boundingBox();
  if (!box) throw new Error('Target element has no boundingBox');
  await moveCursorToBox(page, box, {
    hoverMs: options.hoverMs ?? 350,
    dwellMs: options.dwellMs ?? 250,
    ...options,
    click: true,
  });
}

function round2(value) {
  return Number(value.toFixed(2));
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function runExecutable(command, args) {
  try {
    execFileSync(command, args, { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim() : '';
    throw new Error(`${command} failed: ${stderr || err.message}`);
  }
}

function probeDurationSeconds(file) {
  let out;
  try {
    out = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (err) {
    throw new Error(`ffprobe failed for ${file}: ${err.message}`);
  }
  const value = Number.parseFloat(String(out).trim());
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function computeCrop(page, boxes) {
  const viewport = page.viewportSize() ?? VIEWPORT;
  const vw = viewport.width;
  const vh = viewport.height;
  if (boxes.length === 0) return { x: 0, y: 0, width: vw, height: vh };

  const padX = 48;
  const padY = 40;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  let x = clamp(Math.floor(minX - padX), 0, vw);
  let y = clamp(Math.floor(minY - padY), 0, vh);
  let right = clamp(Math.ceil(maxX + padX), 0, vw);
  let bottom = clamp(Math.ceil(maxY + padY), 0, vh);

  const minW = Math.min(vw, 520);
  const minH = Math.min(vh, 300);
  if (right - x < minW) {
    const grow = minW - (right - x);
    x = clamp(x - Math.floor(grow / 2), 0, Math.max(0, vw - minW));
    right = clamp(x + minW, 0, vw);
    x = Math.max(0, right - minW);
  }
  if (bottom - y < minH) {
    const grow = minH - (bottom - y);
    y = clamp(y - Math.floor(grow / 2), 0, Math.max(0, vh - minH));
    bottom = clamp(y + minH, 0, vh);
    y = Math.max(0, bottom - minH);
  }
  return { x, y, width: right - x, height: bottom - y };
}

function encodeWebp(pngPath, webpPath, budgetBytes) {
  for (const quality of [84, 74, 64, 54]) {
    runExecutable('ffmpeg', [
      '-y',
      '-i',
      pngPath,
      '-c:v',
      'libwebp',
      '-quality',
      String(quality),
      '-compression_level',
      '6',
      webpPath,
    ]);
    if (!budgetBytes || fs.statSync(webpPath).size <= budgetBytes) return;
  }
}

export async function captureAnnotatedShot(page, options) {
  const {
    outDir = DEFAULT_MEDIA_DIR,
    slug,
    stepId,
    targets = [],
    spotlightScrim = false,
    alt,
    caption,
    id,
    publicBase,
    fullViewport = false,
  } = options;
  const cleanSlug = sanitizeSlug(slug);
  const shotId = id ?? stepId;
  if (!shotId) throw new Error('captureAnnotatedShot requires stepId or id');
  if (!alt || String(alt).length < 5) {
    throw new Error(`captureAnnotatedShot requires alt text (>= 5 chars) for "${stepId}"`);
  }

  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.waitForTimeout(250);

  const measured = [];
  for (const target of targets) {
    if (!target || !target.locator) continue;
    const box = await target.locator.boundingBox().catch(() => null);
    if (!box) {
      throw new Error(`[captureAnnotatedShot:${stepId}] Target "${target.id}" has no boundingBox`);
    }
    measured.push({ target, box });
  }
  const viewport = page.viewportSize() ?? VIEWPORT;
  const crop = fullViewport
    ? { x: 0, y: 0, width: viewport.width, height: viewport.height }
    : computeCrop(
        page,
        measured.map((m) => m.box),
      );

  const annotations = measured.map(({ target, box }) => {
    const relX = box.x - crop.x;
    const relY = box.y - crop.y;
    const xPct = round2(clamp((relX / crop.width) * 100, 0, 99.5));
    const yPct = round2(clamp((relY / crop.height) * 100, 0, 99.5));
    const wPct = round2(clamp((box.width / crop.width) * 100, 0.5, 100 - xPct));
    const hPct = round2(clamp((box.height / crop.height) * 100, 0.5, 100 - yPct));
    return {
      id: target.id,
      ...(target.stepNumber ? { stepNumber: target.stepNumber } : {}),
      label: target.label,
      xPct,
      yPct,
      wPct,
      hPct,
      arrow: target.arrow ?? 'none',
      spotlight: Boolean(target.spotlight),
    };
  });

  fs.mkdirSync(path.join(outDir, cleanSlug), { recursive: true });
  const pngPath = path.join(outDir, cleanSlug, `${shotId}.png`);
  const webpPath = path.join(outDir, cleanSlug, `${shotId}.webp`);

  await page
    .evaluate(() => {
      const c = document.getElementById('__bos-docs-cursor');
      if (c) c.style.display = 'none';
    })
    .catch(() => {});

  try {
    await page.screenshot({
      path: pngPath,
      clip: crop,
      animations: 'disabled',
    });
  } finally {
    await page
      .evaluate(() => {
        const c = document.getElementById('__bos-docs-cursor');
        if (c) c.style.display = '';
      })
      .catch(() => {});
  }

  encodeWebp(pngPath, webpPath, 180 * 1024);
  fs.rmSync(pngPath, { force: true });

  const prefix = publicBase ?? mediaUrl(cleanSlug, '').replace(/\/$/, '');
  return {
    id: shotId,
    src: `${prefix}/${shotId}.webp`,
    alt,
    ...(caption ? { caption } : {}),
    width: Math.round(crop.width),
    height: Math.round(crop.height),
    spotlightScrim: Boolean(spotlightScrim),
    annotations,
  };
}

function vp9Args({ input, output, pass, passLog, trimStartSec, durationSec, crf, fps, cpuUsed }) {
  const args = ['-y'];
  if (trimStartSec > 0) args.push('-ss', String(trimStartSec));
  if (durationSec > 0) args.push('-t', String(durationSec));
  args.push(
    '-i',
    input,
    '-an',
    '-vf',
    `scale=1280:-2:flags=lanczos,fps=${fps}`,
    '-c:v',
    'libvpx-vp9',
    '-b:v',
    '0',
    '-crf',
    String(crf),
    '-row-mt',
    '1',
    '-tile-columns',
    '2',
    '-deadline',
    'good',
    '-cpu-used',
    String(cpuUsed),
    '-pass',
    String(pass),
    '-passlogfile',
    passLog,
  );
  if (pass === 1) args.push('-f', 'null', process.platform === 'win32' ? 'NUL' : '-');
  else args.push(output);
  return args;
}

function mp4Args({ input, output, trimStartSec, durationSec, crf }) {
  const args = ['-y'];
  if (trimStartSec > 0) args.push('-ss', String(trimStartSec));
  if (durationSec > 0) args.push('-t', String(durationSec));
  args.push(
    '-i',
    input,
    '-an',
    '-vf',
    'scale=1280:-2:flags=lanczos,fps=30',
    '-c:v',
    'libx264',
    '-profile:v',
    'high',
    '-level',
    '4.1',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    String(crf),
    '-preset',
    'slow',
    '-movflags',
    '+faststart',
    output,
  );
  return args;
}

function makePoster(mp4Path, posterPath, atSec, budgetBytes) {
  for (const quality of [82, 70, 58, 48]) {
    runExecutable('ffmpeg', [
      '-y',
      '-ss',
      String(atSec),
      '-i',
      mp4Path,
      '-vframes',
      '1',
      '-vf',
      'scale=1280:-2:flags=lanczos',
      '-c:v',
      'libwebp',
      '-quality',
      String(quality),
      '-compression_level',
      '6',
      posterPath,
    ]);
    if (fs.statSync(posterPath).size <= budgetBytes) return;
  }
}

export async function encodeClip(options) {
  const {
    rawWebmPath,
    outDir = DEFAULT_MEDIA_DIR,
    slug,
    trimStartSec = 0,
    durationSec,
    chapters = [],
    caption,
  } = options;
  const cleanSlug = sanitizeSlug(slug);
  if (!rawWebmPath || !fs.existsSync(rawWebmPath)) {
    throw new Error(`encodeClip: raw capture not found: ${rawWebmPath}`);
  }

  const rawDur = probeDurationSeconds(rawWebmPath);
  const trim = Math.max(0, Number(trimStartSec) || 0);
  const available = Math.max(0.5, rawDur - trim);
  const wanted = Math.min(durationSec ? Number(durationSec) : available, 18, available);

  const outFolder = path.join(outDir, cleanSlug);
  fs.mkdirSync(outFolder, { recursive: true });
  const baseName = cleanSlug.split('/').pop();
  const hash = createHash('sha256')
    .update(fs.readFileSync(rawWebmPath))
    .update(String(trim))
    .update(String(wanted))
    .digest('hex')
    .slice(0, 8);

  const webmName = `${baseName}-${hash}.webm`;
  const mp4Name = `${baseName}-${hash}.mp4`;
  const posterName = `${baseName}-${hash}-poster.webp`;
  const webmPath = path.join(outFolder, webmName);
  const mp4Path = path.join(outFolder, mp4Name);
  const posterPath = path.join(outFolder, posterName);

  const passDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bos-vp9-'));
  const passLog = path.join(passDir, 'pass');
  try {
    const vp9Attempts = [
      { crf: 32, fps: 30, cpuUsed: 2 },
      { crf: 35, fps: 30, cpuUsed: 3 },
      { crf: 37, fps: 24, cpuUsed: 3 },
    ];
    for (const attempt of vp9Attempts) {
      const base = {
        input: rawWebmPath,
        output: webmPath,
        passLog,
        trimStartSec: trim,
        durationSec: wanted,
        ...attempt,
      };
      runExecutable('ffmpeg', vp9Args({ ...base, pass: 1, cpuUsed: 4 }));
      runExecutable('ffmpeg', vp9Args({ ...base, pass: 2 }));
      if (fs.statSync(webmPath).size <= 700 * 1024) break;
    }

    const mp4Attempts = [{ crf: 24 }, { crf: 26 }, { crf: 28 }];
    for (const attempt of mp4Attempts) {
      runExecutable(
        'ffmpeg',
        mp4Args({
          input: rawWebmPath,
          output: mp4Path,
          trimStartSec: trim,
          durationSec: wanted,
          crf: attempt.crf,
        }),
      );
      if (fs.statSync(mp4Path).size <= 1.2 * 1024 * 1024) break;
    }

    makePoster(mp4Path, posterPath, Math.min(0.5, Math.max(0, wanted / 2)), 60 * 1024);
  } finally {
    fs.rmSync(passDir, { recursive: true, force: true });
  }

  const finalDur = probeDurationSeconds(mp4Path) || wanted || 12;
  const adjustedChapters = (chapters ?? [])
    .map((chapter) => ({
      step: chapter.step,
      label: chapter.label,
      startSec: Math.max(0, round2(Number(chapter.startSec) - trim)),
    }))
    .sort((a, b) => a.step - b.step);
  if (adjustedChapters.length > 0) adjustedChapters[0].startSec = 0;

  return {
    webmSrc: mediaUrl(cleanSlug, webmName),
    mp4Src: mediaUrl(cleanSlug, mp4Name),
    posterSrc: mediaUrl(cleanSlug, posterName),
    durationSec: round2(clamp(finalDur, 1, 60)),
    ...(caption ? { caption } : {}),
    chapters: adjustedChapters,
  };
}

export function createClipClock() {
  let origin = Date.now();
  let chapters = [];
  return {
    start() {
      origin = Date.now();
      chapters = [];
    },
    mark(step, label) {
      const startSec = round2((Date.now() - origin) / 1000);
      chapters.push({ step, label, startSec });
      return startSec;
    },
    chapters() {
      return chapters.slice();
    },
    elapsed() {
      return round2((Date.now() - origin) / 1000);
    },
  };
}

export async function settlePage(page, extraMs = 400) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.waitForTimeout(extraMs);
}

export function attachMediaToDoc(slug, media = {}) {
  const cleanSlug = sanitizeSlug(slug);
  const filePath = path.resolve(DOCS_CONTENT_DIR, `${cleanSlug}.json`);
  if (!filePath.startsWith(DOCS_CONTENT_DIR + path.sep)) {
    throw new Error(`Doc slug escapes content directory: ${slug}`);
  }
  if (!fs.existsSync(filePath)) {
    throw new Error(`Doc JSON not found: ${filePath}`);
  }

  const rawText = fs.readFileSync(filePath, 'utf8');
  const doc = JSON.parse(rawText);
  const { demo, stepShots, anatomyShot, mediaStatus } = media;

  if (mediaStatus) {
    if (!doc.frontmatter) doc.frontmatter = {};
    doc.frontmatter.mediaStatus = mediaStatus;
  }
  if (anatomyShot) {
    doc.anatomyShot = anatomyShot;
  }
  if (demo) {
    doc.demo = { ...(doc.demo ?? {}), ...demo };
  }
  if (stepShots) {
    const entries = Array.isArray(stepShots)
      ? stepShots.map((entry) => {
          if (entry && typeof entry === 'object' && 'stepId' in entry) {
            return [entry.stepId, entry.shot ?? entry];
          }
          return [entry?.stepId ?? entry?.id, entry];
        })
      : Object.entries(stepShots);
    const steps = Array.isArray(doc.steps) ? doc.steps : [];
    for (const [stepId, shot] of entries) {
      if (!stepId || !shot) continue;
      const step = steps.find((s) => s && s.id === stepId);
      if (step) step.shot = shot;
    }
  }

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
  return doc;
}
