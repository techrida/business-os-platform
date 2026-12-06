// X-W03: an editor restores an older workflow version and a second person publishes it; Try it shows who would
// approve. Uses only match_exception, and only unchanged copies of its seeded spec, so its live route never changes.
import { expect, test, type Locator, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const NAME = 'Match exception approval';

function row(page: Page): Locator {
  return page.locator('li', { has: page.locator('summary', { hasText: NAME }) });
}

async function open(page: Page): Promise<Locator> {
  await page.goto('/settings/workflows');
  await row(page).locator('summary').first().click();
  return row(page);
}

/** The first number the pattern captures in the first visible text it matches. */
async function numberIn(scope: Page | Locator, pattern: RegExp): Promise<number> {
  const text = await scope.getByText(pattern).first().textContent();
  const found = pattern.exec(text ?? '');
  if (!found?.[1]) throw new Error(`No number in "${text ?? ''}"`);
  return Number(found[1]);
}

async function publish(page: Page, version: number) {
  const wf = await open(page);
  await wf.getByRole('button', { name: `Publish version ${version} of ${NAME}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText(`Version ${version} is published.`).first()).toBeVisible();
}

test('workflow restore: an editor restores an older version and a second person publishes it', async ({
  browser,
  baseURL,
}) => {
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  let mgmt: Awaited<ReturnType<typeof signInAs>> | undefined;
  try {
    // 1. The version in use now.
    let wf = await open(founder.page);
    const n = await numberIn(wf, /^In use: version (\d+)\.$/);

    // 2. The founder saves an unchanged copy as a draft. An earlier half-finished run may have left a draft, so
    // the draft number is read, not computed.
    await wf.getByText('Edit as a new draft').click();
    await wf.getByRole('button', { name: /^Save as draft version \d+$/ }).click();
    const d = await numberIn(founder.page, /Saved as draft version (\d+)\./);

    // 3. Management publishes it, so version n is retired.
    mgmt = await signInAs(browser, app, 'management');
    await publish(mgmt.page, d);

    // 4. The founder restores version n as a new draft.
    wf = await open(founder.page);
    await wf.getByRole('button', { name: `Restore version ${n} of ${NAME}` }).click();
    await founder.page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click();
    const restored = /Restored version \d+ as draft version (\d+)\./;
    const r = await numberIn(founder.page, restored);
    await expect(founder.page.getByText(restored).first()).toContainText(
      `Restored version ${n} as draft version`,
    );
    await captureBoth(founder.page, 'x-w03-restore');
    await founder.page.setViewportSize({ width: 390, height: 844 });
    await fits(founder.page);
    await founder.page.setViewportSize({ width: 1280, height: 844 });

    // 5. Management publishes the restored draft.
    await publish(mgmt.page, r);
    wf = await open(mgmt.page);
    await expect(wf.getByText(`In use: version ${r}.`, { exact: true })).toBeVisible();
  } finally {
    await founder.context.close();
    await mgmt?.context.close();
  }
});

test('workflow Try it: the founder sees who would approve a match exception', async ({
  browser,
  baseURL,
}) => {
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  const { page } = founder;
  try {
    const wf = await open(page);
    await wf.locator('summary', { hasText: /^Try it/ }).click();
    // The Try it disclosure sits inside the row's article; the row's own details also holds it, so scope past it.
    const area = wf.locator('article details', {
      has: page.locator('summary', { hasText: /^Try it/ }),
    });
    await area.getByLabel('Total amount (NPR)').fill('5000');
    await area.getByRole('button', { name: 'Try it', exact: true }).click();
    await expect(area.getByRole('heading', { name: /^Version / }).first()).toBeVisible();
    await expect(area.getByText('Step 1: Role: Finance').first()).toBeVisible();
    await captureBoth(page, 'x-w03-try-it');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
  } finally {
    await founder.context.close();
  }
});
