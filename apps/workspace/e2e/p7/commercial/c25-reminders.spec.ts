// C25: by default reminders send no email. Finance changes the rules, reads the sample and restores the send hour.
import { expect, test, type Page } from '@playwright/test';

import { listMessages } from '../../helpers/mailpit';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const hour = (page: Page) => page.locator('input[type="hidden"][name="sendHour"]');
async function setHour(page: Page, value: string) {
  await hour(page).locator('..').getByRole('button').click();
  await page.getByRole('option', { name: `${value.padStart(2, '0')}:00`, exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
}

test('Finance sets reminder rules and sees the email', async ({ browser, baseURL }) => {
  const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  const { page } = signed;
  try {
    await page.goto('/receivables/reminders');
    await expect(page.getByRole('link', { name: 'Reminders', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByText('Reminder emails are switched off')).toBeVisible();
    await expect(page.getByText('Subject: Payment reminder for Sample Customer')).toBeVisible();
    await expect(hour(page)).toHaveValue('10');
    await captureBoth(page, 'c25-reminder-rules');
    await setHour(page, '11');
    await page.reload();
    await expect(hour(page)).toHaveValue('11');
    await setHour(page, '10');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    expect(
      (await listMessages()).filter((message) => message.Subject.startsWith('Payment reminder')),
    ).toEqual([]);
  } finally {
    await signed.context.close();
  }
});
