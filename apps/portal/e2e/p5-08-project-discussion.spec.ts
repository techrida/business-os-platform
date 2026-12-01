import { existsSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { signInAs } from '../../workspace/e2e/helpers/memo-flow';
import { projectId } from '../../workspace/e2e/helpers/p5-project';

test.describe.configure({ mode: 'serial' });

const state = process.env.PORTAL_E2E_CUSTOMER_USER_STATE;
test.use({ storageState: state });
test('a customer with read access alone sees the project discussion without a comment box', async ({
  browser,
  page,
}) => {
  const id = projectId();
  const workspace = process.env.BASE_URL;
  test.skip(
    !id ||
      !workspace ||
      !state ||
      !existsSync(state) ||
      !process.env.PORTAL_E2E_BASE_URL ||
      !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires the real customer role editor and customer project',
  );
  test.setTimeout(180_000);
  const founder = await signInAs(browser, workspace!, 'founder');
  const staff = founder.page;
  const grant = staff.getByRole('checkbox', { name: 'Comment on projects in portal' });
  async function persist() {
    await staff.getByRole('button', { name: 'Review changes' }).click();
    const review = staff.getByRole('dialog');
    await expect(review.getByRole('heading', { name: 'What changes', exact: false })).toBeVisible();
    for (const checkbox of await review.getByRole('checkbox').all()) await checkbox.check();
    await review.getByRole('button', { name: 'Save changes' }).click();
    await expect(review).toBeHidden();
  }
  try {
    await staff.goto('/settings/access/roles/customer_user');
    await expect(grant).toBeVisible();
    const wasOn = await grant.isChecked();
    try {
      if (wasOn) {
        await grant.uncheck();
        await persist();
      }
      await page.goto('/projects/' + id);
      await page.getByRole('tab', { name: /^Discussion/ }).click();
      await expect(
        page.getByRole('tabpanel').getByRole('heading', { name: 'Discussion' }),
      ).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Post comment' })).toHaveCount(0);
    } finally {
      if (wasOn) {
        await staff.reload();
        await expect(grant).toBeVisible();
        if (!(await grant.isChecked())) {
          await grant.check();
          await persist();
        }
        await staff.reload();
        await expect(grant).toBeChecked();
      }
    }
  } finally {
    await founder.context.close();
  }
});
