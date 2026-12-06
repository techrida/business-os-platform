// C12: Settings > Templates. Management cannot open it (R-64); the Founder writes a quotation template, previews it,
// publishes it and makes it the company default, then puts the old default back and retires the new one.
// The new template is the tenant default only between "Set as default" and the restore below: a quotation another spec
// renders in that window prints it (C12 hand-off to the lead).
import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

const LIBRARY = '/settings/documents/templates';
const main = (page: Page) => page.getByRole('main');
const rowOf = (page: Page, name: string) =>
  main(page)
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name, exact: true }) });
const defaultCell = (page: Page, name: string) =>
  rowOf(page, name).getByRole('cell', { name: 'Default', exact: true });
const chip = (page: Page, label: string) => main(page).getByText(label, { exact: true }).first();

async function openTemplate(page: Page, name: string) {
  await page.goto(`${LIBRARY}?documentType=quotation`);
  await rowOf(page, name).getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

async function setDefault(page: Page, name: string) {
  await openTemplate(page, name);
  await page.getByRole('button', { name: 'Set as default', exact: true }).click();
  await expect(main(page).getByText('This template is now the default.')).toBeVisible();
}

test('the Founder publishes a second quotation template and makes it the default; Management cannot open Templates', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const appBase = baseURL ?? 'https://app.localhost';

  await test.step('Management is sent away from Templates', async () => {
    const management = await signInAs(browser, appBase, 'management');
    try {
      await management.page.goto(LIBRARY);
      await expect(management.page).not.toHaveURL(/\/settings\/documents\/templates/);
    } finally {
      await management.context.close();
    }
  });

  const founder = await signInAs(browser, appBase, 'founder');
  const { page } = founder;
  const name = `E2E template ${Date.now()}`;
  let previousDefault = '';
  let madeDefault = false;
  try {
    await test.step('the library shows the current default', async () => {
      await page.goto(LIBRARY);
      await expect(page.getByRole('heading', { level: 1, name: 'Templates' })).toBeVisible();
      const row = main(page)
        .getByRole('row')
        .filter({ has: page.getByRole('cell', { name: 'Default', exact: true }) })
        .first();
      previousDefault = (await row.getByRole('link').first().textContent())?.trim() ?? '';
      expect(previousDefault).not.toBe('');
      await capture(page, 'c12-template-library');
    });

    await test.step('a new template starts from the default; a field goes into Scope', async () => {
      await main(page).getByRole('link', { name: 'New template', exact: true }).click();
      await expect(page).toHaveURL(/\/settings\/documents\/templates\/new/);
      await page.getByLabel('Name', { exact: true }).fill(name);
      const scope = page.locator('li[data-key="scope"]');
      await scope.getByLabel('Title', { exact: true }).fill('Project scope');
      await scope.getByRole('button', { name: 'Insert field', exact: true }).click();
      const picker = page.getByRole('dialog', { name: 'Insert field' });
      await picker.getByRole('button', { name: /^Customer legal name/ }).click();
      await expect(picker).toBeHidden();
      await expect(scope.getByLabel('Body', { exact: true })).toHaveValue(
        /\{\{customer\.legal_name\}\}/,
      );
      await capture(page, 'c12-template-editor');
    });

    await test.step('Preview draws the PDF', async () => {
      await page.getByRole('button', { name: 'Preview', exact: true }).click();
      const preview = page.getByRole('dialog', { name: 'Preview' });
      await expect(preview.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
      await preview.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(preview).toBeHidden();
    });

    await test.step('save, publish and set as default', async () => {
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await expect(page).toHaveURL(/\/settings\/documents\/templates\/[0-9a-f-]{36}$/);
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await expect(main(page).getByText('Template published.')).toBeVisible();
      await expect(chip(page, 'Published')).toBeVisible();
      await page.getByRole('button', { name: 'Set as default', exact: true }).click();
      madeDefault = true;
      await expect(main(page).getByText('This template is now the default.')).toBeVisible();
    });

    await test.step('the library marks the new default only', async () => {
      await page.goto(`${LIBRARY}?documentType=quotation`);
      await expect(defaultCell(page, name)).toBeVisible();
      await expect(defaultCell(page, previousDefault)).toHaveCount(0);
    });

    await test.step('the editor fits a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openTemplate(page, name);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      await fits(page);
      await capture(page, 'c12-template-editor');
      await page.setViewportSize({ width: 1280, height: 844 });
    });
  } finally {
    // A default cannot be retired (409 template_is_default): put the old default back first.
    if (madeDefault) {
      await test.step('restore the old default and retire the new template', async () => {
        await page.setViewportSize({ width: 1280, height: 844 });
        await setDefault(page, previousDefault);
        await openTemplate(page, name);
        await page.getByRole('button', { name: 'Retire', exact: true }).click();
        await page
          .getByRole('alertdialog', { name: 'Retire this template?' })
          .or(page.getByRole('dialog', { name: 'Retire this template?' }))
          .getByRole('button', { name: 'Retire', exact: true })
          .click();
        await expect(chip(page, 'Retired')).toBeVisible();
      });
    }
    await founder.context.close();
  }
});
