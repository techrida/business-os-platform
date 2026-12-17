// The review run against the real stack (P7 unit H25, browser check E1): HR opens a cycle on the seeded "Annual
// review" template, the employee writes and submits a self-review and proposes a goal on a 360 px phone, and the
// line manager evaluates the review.
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { pickFromCombobox } from '../../helpers/fixture-flow';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

test('employee and manager run a review', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const letters = [...crypto.randomUUID().replaceAll('-', '')]
    .filter((c) => /[a-z]/.test(c))
    .slice(0, 6)
    .join('');
  const cycleName = `E2E review ${letters}`;
  const short = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

  const hr = await signInAs(browser, app, 'hrhead');
  try {
    await hr.page.setViewportSize({ width: 1280, height: 800 });
    await hr.page.goto('/performance/cycles/new');
    await hr.page.getByLabel('Name', { exact: true }).fill(cycleName);
    await fillDateField(hr.page, 'Period start', '2026-01-01');
    await fillDateField(hr.page, 'Period end', '2026-12-31');
    await chooseOption(selectByLabel(hr.page, 'Template version'), {
      label: 'Annual review',
    });
    await hr.page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(hr.page).toHaveURL(/\/performance\/cycles\/[0-9a-f-]+$/);

    await pickFromCombobox(hr.page, 'Participant', 'Anita', 'Anita Break');
    await hr.page.getByRole('button', { name: 'Add participant', exact: true }).click();
    const participant = hr.page
      .getByRole('table', { name: 'Participants' })
      .getByRole('row')
      .filter({ hasText: 'Anita Break' });
    await expect(participant).toHaveCount(1);
    await expect(participant.getByRole('cell').first()).toBeVisible();

    await hr.page.getByRole('button', { name: 'Open cycle', exact: true }).click();
    const confirm = hr.page.getByRole('dialog', { name: 'Open this cycle?' });
    await confirm.getByRole('button', { name: 'Open cycle', exact: true }).click();
    await expect(confirm).toBeHidden();
  } finally {
    await hr.context.close();
  }

  const employee = await signInAs(browser, app, 'employee');
  try {
    await employee.page.setViewportSize({ width: 360, height: 800 });
    await employee.page.goto('/performance');
    const row = employee.page.getByRole('row').filter({ hasText: cycleName });
    await expect(row).toContainText('Your turn');
    await row.getByRole('link', { name: 'Open', exact: true }).click();

    const self = employee.page.getByRole('region', { name: 'Self-review' });
    await chooseOption(selectByLabel(self, 'Overall rating'), {
      label: '4 · Above expectations',
    });
    await self
      .getByLabel('Highlights of the period', { exact: true })
      .fill('Shipped the intake form');
    await self.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(self.getByText('Saved.')).toBeVisible();

    const goals = employee.page.getByRole('region', { name: 'Goals' });
    await goals.getByRole('button', { name: 'Add goal', exact: true }).click();
    await goals.getByLabel('Goal', { exact: true }).fill('Ship the intake form');
    await goals.getByRole('button', { name: 'Save goals', exact: true }).click();
    await expect(goals.getByText('Goals saved.')).toBeVisible();

    await self.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(self.getByText('Submitted.')).toBeVisible();
    await expect(employee.page.getByText('Self-review submitted')).toBeVisible();
    await expect(employee.page.getByText('Not released yet.')).toBeVisible();
    await fits(employee.page);
  } finally {
    await employee.context.close();
  }

  const manager = await signInAs(browser, app, 'linemanager');
  try {
    await manager.page.goto('/performance/team');
    const row = manager.page.getByRole('row').filter({ hasText: cycleName });
    await row.getByRole('link', { name: 'Open', exact: true }).click();

    const selfRead = manager.page.getByRole('region', { name: 'Self-review' });
    await expect(selfRead.getByText('Above expectations')).toBeVisible();

    const evaluation = manager.page.getByRole('region', { name: 'Manager evaluation' });
    await chooseOption(selectByLabel(evaluation, 'Overall rating'), {
      label: '3 · Meets expectations',
    });
    await evaluation
      .getByLabel('Highlights of the period', { exact: true })
      .fill('Steady work through the year');
    await evaluation.getByLabel('Manager rating', { exact: true }).fill('3.5');
    await evaluation.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(evaluation.getByText('Submitted.')).toBeVisible();
    await expect(manager.page.getByText('Manager evaluation submitted')).toBeVisible();
    await captureBoth(manager.page, `h25-review-run-${short}`);
  } finally {
    await manager.context.close();
  }
});
