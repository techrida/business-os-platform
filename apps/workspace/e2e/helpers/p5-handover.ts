import { expect, type Page } from '@playwright/test';

import { captureBoth } from './p5-project';
import { idFromUrl, pickFromCombobox } from './fixture-flow';

/** Sales uses the commercial evidence that Accounting attached when confirming the order. */
export async function handOver(sales: Page, pm: Page, orderId: string) {
  await sales.goto('/handovers');
  await sales.getByRole('button', { name: 'New handover' }).click();
  await sales.getByLabel('Sales order ID').fill(orderId);
  await sales.getByRole('button', { name: 'Create draft' }).click();
  await expect(sales).toHaveURL(/\/handovers\/[\da-f-]{36}$/);
  const handoverId = idFromUrl(sales);
  await pickFromCombobox(sales, 'Proposed Project Manager', 'Dev Founder', 'Dev Founder');
  for (const label of [
    'Scope',
    'Exclusions',
    'Commercial terms',
    'Payment plan',
    'Milestones',
    'Customer access',
    'Risks',
    'Dependencies',
  ]) {
    await sales.getByLabel(label, { exact: true }).fill('Phase 5 delivery agreement: ' + label);
  }
  await expect(sales.getByText('No supporting documents attached.', { exact: true })).toBeVisible();
  await sales.getByRole('button', { name: 'Attach', exact: true }).first().click();
  await expect(sales.getByText('No supporting documents attached.', { exact: true })).toBeHidden();
  await sales.getByRole('button', { name: 'Save Draft' }).click();
  const submit = sales.getByRole('button', { name: 'Submit for PM Review' });
  await submit.click();
  await expect(sales.getByText('Handover submitted', { exact: true })).toBeVisible();
  await pm.goto(sales.url());
  await pm.getByRole('button', { name: 'Return Handover' }).click();
  const dialog = pm.getByRole('dialog');
  const reason = 'Identify who will arrange customer access.';
  await dialog.getByLabel('Reason').fill(reason);
  await dialog.getByRole('button', { name: 'Return handover' }).click();
  await expect(dialog).toBeHidden();
  await sales.reload();
  await expect(sales.getByRole('main').getByText(reason, { exact: true })).toBeVisible();
  await captureBoth(sales, '16-handover-returned');
  await sales
    .getByLabel('Customer access', { exact: true })
    .fill('Sales will arrange customer access.');
  await sales.getByRole('button', { name: 'Save Draft' }).click();
  await submit.click();
  await expect(sales.getByText('Handover submitted', { exact: true })).toBeVisible();
  await pm.reload();
  await pm.getByRole('button', { name: 'Accept Handover' }).click();
  await dialog.getByRole('button', { name: 'Accept handover' }).click();
  await pm.getByRole('link', { name: 'View draft project' }).click();
  await expect(pm.getByText('Draft', { exact: true }).first()).toBeVisible();
  return { handoverId, projectId: idFromUrl(pm) };
}
