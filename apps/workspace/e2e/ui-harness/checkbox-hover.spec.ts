import { expect, test, type Locator, type Page } from '@playwright/test';

import { serveHarness } from './serve';

/**
 * A ticked checkbox must stay ticked while the pointer is on it. The empty-box hover rule once
 * out-ranked the checked fill, so hovering a ticked box turned it light grey and the white tick
 * vanished. The harness page carries the real checkbox CSS and tokens:
 * `pnpm --filter @bos/workspace exec playwright test --project=ui`.
 */

let harness: Awaited<ReturnType<typeof serveHarness>>;

test.beforeAll(async () => {
  harness = await serveHarness();
});

test.afterAll(() => {
  harness?.close();
});

/** The computed colour a token resolves to on this page. */
async function token(page: Page, name: string): Promise<string> {
  return page.evaluate((prop) => {
    const probe = document.createElement('div');
    probe.style.backgroundColor = `var(${prop})`;
    document.body.append(probe);
    const value = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return value;
  }, name);
}

function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
    const c = Number(v) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

async function paint(box: Locator) {
  return box.evaluate((el) => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, icon: s.color, outline: s.outlineStyle };
  });
}

/** Applies a theme the way the app does, on <html>. */
async function open(page: Page, theme: 'light' | 'dark') {
  await page.goto(harness.origin);
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
}

/** Puts keyboard focus (focus-visible) and the pointer on the box at the same time. */
async function focusAndHover(page: Page, box: Locator) {
  // Leaving and coming back by Tab makes the browser treat the focus as keyboard focus.
  await box.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(box).toBeFocused();
  await box.hover();
}

for (const theme of ['light', 'dark'] as const) {
  for (const name of ['Ticked', 'Some ticked']) {
    test(`${theme}, ${name}: hover and keyboard focus keep the fill, a step on, and the mark readable`, async ({
      page,
    }) => {
      await open(page, theme);
      const box = page.getByTestId('checkboxes').getByRole('checkbox', { name, exact: true });
      const rest = await paint(box);
      expect(rest.bg).toBe(await token(page, '--checkbox-checked-bg'));

      await focusAndHover(page, box);
      const hovered = await paint(box);
      expect(hovered.outline).toBe('solid');
      expect(hovered.bg).not.toBe(await token(page, '--checkbox-hover-bg'));
      expect(hovered.bg).toBe(await token(page, '--action-primary-hover'));
      expect(hovered.bg).not.toBe(rest.bg);
      // WCAG 1.4.11: the mark is a graphic, so 3:1 against its fill.
      expect(contrast(hovered.bg, hovered.icon)).toBeGreaterThanOrEqual(3);
      // The mark is drawn, in the colour that was measured.
      // (The partly-ticked dash is a zero-height path, so visibility is checked on its svg.)
      await expect(box.locator('svg')).toBeVisible();
      const stroke = await box.locator('svg path').evaluate((el) => getComputedStyle(el).stroke);
      expect(stroke).toBe(hovered.icon);
    });
  }

  test(`${theme}: an empty box still lightens on hover`, async ({ page }) => {
    await open(page, theme);
    const box = page.getByTestId('checkboxes').getByRole('checkbox', { name: 'Empty' });
    await box.hover();
    expect((await paint(box)).bg).toBe(await token(page, '--checkbox-hover-bg'));
  });
}

test('high contrast mode: a ticked box stays Highlight under the pointer', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto(harness.origin);
  const box = page.getByTestId('checkboxes').getByRole('checkbox', { name: 'Ticked', exact: true });
  await focusAndHover(page, box);
  const highlight = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'forced-color-adjust: none; background-color: Highlight';
    document.body.append(probe);
    const value = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return value;
  });
  expect((await paint(box)).bg).toBe(highlight);
});
