import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import { timeAction } from '../helpers/flow-timing';

/**
 * The page timer must stop when the result appears, not when Playwright's backing-off retries
 * next look (they wait up to 500 ms between checks). A plain page shows its result a known delay
 * after the click, so it needs no stack: `pnpm --filter @bos/workspace exec playwright test --project=ui`.
 */

type Row = { name: string; pageMs: number; ok: boolean };

async function fixture(page: Page, delayMs: number | null, shownBefore = false) {
  await page.setContent(`
    <button type="button">Save</button>
    ${shownBefore ? '<p>Saved</p>' : ''}
    <script>
      document.querySelector('button').addEventListener('click', () => {
        if (${delayMs} === null) return;
        setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<p>Saved</p>'), ${delayMs});
      });
    </script>`);
  return {
    button: page.getByRole('button', { name: 'Save' }),
    result: page.getByText('Saved', { exact: true }),
  };
}

function rows(file: string): Row[] {
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Row);
}

test.beforeEach(() => {
  process.env.BOS_QA_FLOW_TIMINGS_FILE = test.info().outputPath('timings.jsonl');
});

for (const delayMs of [300, 600]) {
  test(`stops within 50 ms of a result shown ${delayMs} ms after the click`, async ({ page }) => {
    const { button, result } = await fixture(page, delayMs);
    await timeAction('save', button, result, async () => {
      await expect(result).toBeVisible();
    });
    const [row] = rows(process.env.BOS_QA_FLOW_TIMINGS_FILE!);
    expect(row).toMatchObject({ name: 'save', ok: true });
    expect(row!.pageMs).toBeGreaterThanOrEqual(delayMs);
    // 50 ms plus 10 ms for a busy CI runner (one run read 650.08 ms): a retry poll lands 100 ms or more late.
    expect(row!.pageMs).toBeLessThan(delayMs + 50 + 10);
  });
}

test('fails loudly when the result never appears, and records the failed attempt', async ({
  page,
}) => {
  const { button, result } = await fixture(page, null);
  await expect(
    timeAction('save', button, result, async () => {
      await expect(result).toBeVisible({ timeout: 700 });
    }),
  ).rejects.toThrow(/toBeVisible/);
  expect(rows(process.env.BOS_QA_FLOW_TIMINGS_FILE!)).toMatchObject([{ name: 'save', ok: false }]);
});

test('refuses a result already on screen before the click', async ({ page }) => {
  const { button, result } = await fixture(page, 0, true);
  await expect(timeAction('save', button, result, () => Promise.resolve())).rejects.toThrow(
    /already visible before the click/,
  );
});
