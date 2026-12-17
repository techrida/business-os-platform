// Moderation and acknowledgement flow (P7 unit H26), built on H25's review run.
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { pickFromCombobox } from '../../helpers/fixture-flow';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

test('HR moderates and releases, the employee acknowledges, HR finalises', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const app = baseURL ?? 'https://app.localhost';
  const letters = [...crypto.randomUUID().replaceAll('-', '')]
    .filter((c) => /[a-z]/.test(c))
    .slice(0, 6)
    .join('');
  const cycleName = `E2E H26 ${letters}`;

  const hrCreate = await signInAs(browser, app, 'hrhead');
  let cyclePath = '';
  try {
    await hrCreate.page.setViewportSize({ width: 1280, height: 800 });
    await hrCreate.page.goto('/performance/cycles/new');
    await hrCreate.page.getByLabel('Name', { exact: true }).fill(cycleName);
    await fillDateField(hrCreate.page, 'Period start', '2026-01-01');
    await fillDateField(hrCreate.page, 'Period end', '2026-12-31');
    await chooseOption(selectByLabel(hrCreate.page, 'Template version'), {
      label: 'Annual review',
    });
    await hrCreate.page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(hrCreate.page).toHaveURL(/\/performance\/cycles\/[0-9a-f-]+$/);
    cyclePath = new URL(hrCreate.page.url()).pathname;
    await pickFromCombobox(hrCreate.page, 'Participant', 'Anita', 'Anita Break');
    await hrCreate.page.getByRole('button', { name: 'Add participant', exact: true }).click();
    await expect(
      hrCreate.page
        .getByRole('table', { name: 'Participants' })
        .getByRole('row')
        .filter({ hasText: 'Anita Break' }),
    ).toHaveCount(1);
    await hrCreate.page.getByRole('button', { name: 'Open cycle', exact: true }).click();
    const confirm = hrCreate.page.getByRole('dialog', { name: 'Open this cycle?' });
    await confirm.getByRole('button', { name: 'Open cycle', exact: true }).click();
    await expect(confirm).toBeHidden();
  } finally {
    await hrCreate.context.close();
  }

  const employee = await signInAs(browser, app, 'employee');
  try {
    await employee.page.setViewportSize({ width: 360, height: 800 });
    await employee.page.goto('/performance');
    const row = employee.page.getByRole('row').filter({ hasText: cycleName });
    await row.getByRole('link', { name: 'Open', exact: true }).click();
    const self = employee.page.getByRole('region', { name: 'Self-review' });
    await chooseOption(selectByLabel(self, 'Overall rating'), { label: '4 · Above expectations' });
    await self
      .getByLabel('Highlights of the period', { exact: true })
      .fill('Shipped the intake form');
    await self.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(self.getByText('Submitted.')).toBeVisible();
    await employee.page.reload();
    await expect(self.getByText('Shipped the intake form', { exact: true })).toBeVisible();
    await expect(self.getByRole('button', { name: 'Submit', exact: true })).toHaveCount(0);
  } finally {
    await employee.context.close();
  }

  const manager = await signInAs(browser, app, 'linemanager');
  try {
    await manager.page.goto('/performance/team');
    const row = manager.page.getByRole('row').filter({ hasText: cycleName });
    await row.getByRole('link', { name: 'Open', exact: true }).click();
    const evaluation = manager.page.getByRole('region', { name: 'Manager evaluation' });
    await chooseOption(selectByLabel(evaluation, 'Overall rating'), {
      label: '4 · Above expectations',
    });
    await evaluation
      .getByLabel('Highlights of the period', { exact: true })
      .fill('Strong delivery this year');
    await evaluation.getByLabel('Manager rating', { exact: true }).fill('4');
    await evaluation.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(evaluation.getByText('Submitted.')).toBeVisible();
  } finally {
    await manager.context.close();
  }

  const hr = await signInAs(browser, app, 'hrhead');
  try {
    await hr.page.setViewportSize({ width: 1280, height: 800 });
    await hr.page.goto(cyclePath);
    for (const expectedPhase of ['Manager review', 'Moderation'] as const) {
      await hr.page.getByRole('button', { name: 'Next phase', exact: true }).click();
      const dialog = hr.page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Next phase', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(hr.page.getByText(expectedPhase, { exact: true })).toBeVisible();
    }
    const reviewRow = hr.page
      .getByRole('table', { name: 'Reviews' })
      .getByRole('row')
      .filter({ hasText: 'Anita Break' });
    await reviewRow.getByRole('link', { name: 'Open', exact: true }).click();
    const moderation = hr.page.getByRole('region', { name: 'Moderation' });
    await moderation.getByLabel('Final rating').fill('3.5');
    await moderation.getByLabel('Moderation note').fill('Calibrated against the team');
    await moderation.getByRole('button', { name: 'Moderate', exact: true }).click();
    await expect(moderation.getByText('Moderated.')).toBeVisible();
    const release = hr.page.getByRole('region', { name: 'Release and acknowledgement' });
    await release.getByRole('button', { name: 'Release', exact: true }).click();
    await expect(release.getByText('Released.')).toBeVisible();
  } finally {
    await hr.context.close();
  }

  const employeeAck = await signInAs(browser, app, 'employee');
  try {
    await employeeAck.page.setViewportSize({ width: 360, height: 800 });
    await employeeAck.page.goto('/performance');
    const row = employeeAck.page.getByRole('row').filter({ hasText: cycleName });
    await row.getByRole('link', { name: 'Open', exact: true }).click();
    await expect(
      employeeAck.page.getByRole('region', { name: 'Manager evaluation' }),
    ).toBeVisible();
    await expect(employeeAck.page.getByRole('region', { name: 'Final rating' })).toContainText(
      '3.50',
    );
    const ack = employeeAck.page.getByRole('region', { name: 'Acknowledge', exact: true });
    await ack.getByLabel('Comment').fill('I expected a 4');
    await ack.getByLabel('I disagree with this review').check();
    await ack.getByRole('button', { name: 'Acknowledge', exact: true }).click();
    await expect(ack).toHaveCount(0);
    await expect(employeeAck.page.getByText('Acknowledged', { exact: true })).toBeVisible();
    await expect(
      employeeAck.page
        .getByRole('region', { name: 'Release and acknowledgement' })
        .getByText('I expected a 4', { exact: true }),
    ).toBeVisible();
    await fits(employeeAck.page);
  } finally {
    await employeeAck.context.close();
  }

  const hrFinal = await signInAs(browser, app, 'hrhead');
  try {
    await hrFinal.page.goto(cyclePath);
    const row = hrFinal.page
      .getByRole('table', { name: 'Reviews' })
      .getByRole('row')
      .filter({ hasText: 'Anita Break' });
    await row.getByRole('link', { name: 'Open', exact: true }).click();
    const release = hrFinal.page.getByRole('region', { name: 'Release and acknowledgement' });
    await release.getByRole('button', { name: 'Finalise', exact: true }).click();
    await expect(release.getByText('Finalised.')).toBeVisible();
    await expect(hrFinal.page.getByText('Final', { exact: true })).toBeVisible();
    await expect(hrFinal.page.getByText('Content fingerprint (SHA-256)')).toBeVisible();
    await expect(
      hrFinal.page.getByRole('button', { name: /Moderate|Release|Finalise|Save|Submit/ }),
    ).toHaveCount(0);
    await captureBoth(hrFinal.page, 'h26-finalised');
  } finally {
    await hrFinal.context.close();
  }
});
