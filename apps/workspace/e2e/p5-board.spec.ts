import { expect, test } from '@playwright/test';
import { signInAs } from './helpers/memo-flow';
import { capture, fits, projectId } from './helpers/p5-project';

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
    const title = 'Internal delivery task ' + id + ' ' + Date.now();
    await page.getByRole('button', { name: 'New work item' }).click();
    const dialog = page.getByRole('dialog', { name: 'New work item' });
    await dialog.getByLabel('Title', { exact: true }).fill(title);
    await dialog.getByRole('button', { name: 'Create work item' }).click();
    await expect(dialog).toBeHidden();
    const layouts = page.getByRole('group', { name: 'Layout' });
    async function show(label: string) {
      const button = layouts.getByRole('button', { name: label, exact: true });
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
    }
    await show('Kanban');
    const board = page.getByRole('region', { name: 'Kanban board' });
    const card = board.getByRole('article').filter({ hasText: title });
    const destination = board.getByRole('region').filter({ hasNotText: title }).first();
    const state = await destination.getAttribute('aria-label');
    expect(state).toBeTruthy();
    await card.dragTo(destination);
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
    for (const view of ['List', 'Spreadsheet', 'Calendar', 'Timeline']) await show(view);
  } finally {
    await context.close();
  }
});
