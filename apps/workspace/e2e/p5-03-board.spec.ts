import { expect, test } from '@playwright/test';
import { signInAs } from './helpers/memo-flow';
import { capture, fits, projectId } from './helpers/p5-project';

test.describe.configure({ mode: 'serial' });

test('a Kanban drag persists in the new state and all five layouts open', async ({
  browser,
  baseURL,
}) => {
  const id = projectId();
  test.skip(
    !id || !process.env.BASE_URL || !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires a Phase 5 project',
  );
  test.setTimeout(120_000);
  const { page, context } = await signInAs(browser, baseURL!, 'founder');
  try {
    await page.goto('/projects/' + id + '/board');
    const title = 'Internal delivery task ' + id;
    const view = page.getByRole('button', { name: 'View', exact: true });
    async function show(label: string) {
      await view.click();
      await page.getByRole('menuitemradio', { name: label, exact: true }).click();
      await view.click();
      await expect(page.getByRole('menuitemradio', { name: label, exact: true })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await page.keyboard.press('Escape');
    }
    await show('Kanban');
    const board = page.getByRole('region', { name: 'Kanban board' });
    const card = board.getByRole('article').filter({ hasText: title });
    const destination = board.getByRole('region').filter({ hasNotText: title }).first();
    const state = await destination.getAttribute('aria-label');
    expect(state).toBeTruthy();
    const moveResponse = page.waitForResponse(
      (res) => res.request().method() === 'POST' && res.url().endsWith('/move'),
    );
    await card.dragTo(destination);
    expect((await moveResponse).status()).toBe(200);
    const moved = board
      .getByRole('region', { name: state!, exact: true })
      .getByRole('button', { name: title, exact: true });
    await expect(moved).toBeVisible();
    await page.reload();
    await show('Kanban');
    await expect(moved).toBeVisible();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.getByRole('button', { name: 'New work item' })).toBeVisible();
      await capture(page, '04-project-board');
      await fits(page);
    }
    await show('List');
    const listGroup = page.locator('section').filter({
      has: page.getByRole('heading', { name: new RegExp(state!) }),
    });
    await expect(listGroup.getByRole('button', { name: title, exact: true })).toBeVisible();
    await show('Spreadsheet');
    const sheet = page.getByRole('table', { name: 'Work items' });
    await expect(sheet.getByRole('row').filter({ hasText: title })).toBeVisible();
    await show('Calendar');
    const unscheduled = page.getByRole('region', { name: 'Unscheduled' });
    await expect(unscheduled.getByText(title, { exact: true })).toBeVisible();
    await show('Gantt');
    const timeline = page.getByRole('region', { name: 'Timeline', exact: true });
    await expect(timeline.getByRole('button').filter({ hasText: title })).toBeVisible();
  } finally {
    await context.close();
  }
});
