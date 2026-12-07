// C25: with reminder emails switched off, Finance changes the rules, reads the sample and restores the send hour.
import { expect, test, type Page } from '@playwright/test';

import { listMessages } from '../../helpers/mailpit';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByName } from '../../helpers/select';

const hour = (page: Page) => page.locator('input[type="hidden"][name="sendHour"]');
async function setHour(page: Page, value: string) {
  await chooseOption(selectByName(page, 'sendHour'), value);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
}

const reminderSwitch = (page: Page) =>
  page.getByRole('checkbox', { name: 'Payment reminders to customers' });

async function setReminderSwitch(page: Page, enabled: boolean) {
  await page.goto('/settings/outbound-messages');
  const box = reminderSwitch(page);
  await expect(box).toBeVisible();
  if ((await box.getAttribute('aria-checked')) !== String(enabled)) {
    await box.click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Changes saved.')).toBeVisible();
    await page.reload();
  }
  await expect(box).toHaveAttribute('aria-checked', String(enabled));
}

test('Finance sets reminder rules and sees the email', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const origin = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, origin, 'founder');
  let initialSwitch: boolean | undefined;
  try {
    // The demo seed deliberately turns the outbound switches on. Exercise the
    // disabled state explicitly as an administrator and restore the prior value.
    await founder.page.goto('/settings/outbound-messages');
    await expect(reminderSwitch(founder.page)).toBeVisible();
    const before = await reminderSwitch(founder.page).getAttribute('aria-checked');
    expect(before).toMatch(/^(true|false)$/);
    initialSwitch = before === 'true';
    await setReminderSwitch(founder.page, false);
    const existing = new Set((await listMessages()).map((message) => message.ID));

    const signed = await signInAs(browser, origin, 'finance');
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
      await page.reload();
      await expect(hour(page)).toHaveValue('10');
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      expect(
        (await listMessages()).filter(
          (message) => !existing.has(message.ID) && message.Subject.startsWith('Payment reminder'),
        ),
      ).toEqual([]);
    } finally {
      await signed.context.close();
    }
  } finally {
    try {
      if (initialSwitch !== undefined) await setReminderSwitch(founder.page, initialSwitch);
    } finally {
      await founder.context.close();
    }
  }
});
