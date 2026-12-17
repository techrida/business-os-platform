// Web check-in from a phone browser with consent, location and a selfie (P7 unit H18, E1).
import { deflateSync } from 'node:zlib';

import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, captureBoth, fits } from '../../helpers/p5-project';

const CONSENT_TEXT = 'E2E check-in terms: my check-in time, location and selfie are recorded.';
const shortSha = (process.env.GITHUB_SHA ?? process.env.BOS_E2E_COMMIT ?? 'local').slice(0, 7);

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, 'ascii');
  const body = Buffer.concat([name, data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function selfiePng64(): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(64, 0);
  header.writeUInt32BE(64, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc(64 * (1 + 64 * 4), 255);
  for (let row = 0; row < 64; row += 1) pixels[row * (1 + 64 * 4)] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('check in and out from a phone with a selfie and a location', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  let employee: Awaited<ReturnType<typeof signInAs>> | undefined;
  try {
    await test.step('the Founder sets the photo and location retention periods', async () => {
      await founder.page.goto('/settings/people/retention');
      for (const name of ['Check-in photos', 'Check-in locations']) {
        const section = founder.page.getByRole('region', { name });
        const months = section.getByLabel('Keep for (months)');
        if ((await months.inputValue()) === '') {
          await months.fill('3');
          await section.getByRole('button', { name: 'Save' }).click();
          await expect(section.getByText('Retention not set')).toHaveCount(0);
          await expect(months).toHaveValue('3');
        }
      }
    });

    await test.step('the Founder writes the consent text when it differs', async () => {
      await founder.page.goto('/settings/people/attendance');
      const consent = founder.page.getByRole('region', { name: 'Consent text' });
      const text = consent.getByLabel('Consent text');
      if ((await text.inputValue()) !== CONSENT_TEXT) {
        await text.fill(CONSENT_TEXT);
        await consent.getByRole('button', { name: 'Save' }).click();
        await expect(founder.page.getByText('Consent text saved.', { exact: false })).toBeVisible();
        await expect(consent.getByText('Web check-in is off')).toHaveCount(0);
      }
    });

    await test.step('the employee agrees and records a selfie check-in on a 360 px phone', async () => {
      employee = await signInAs(browser, app, 'employee');
      const { context, page } = employee;
      await page.setViewportSize({ width: 360, height: 780 });
      await context.grantPermissions(['geolocation'], { origin: new URL(app).origin });
      await context.setGeolocation({ latitude: 27.7172, longitude: 85.324 });
      await page.goto('/attendance/check-in');

      const agree = page.getByRole('button', { name: 'I agree' });
      const submit = page.getByRole('button', { name: /^Check (in|out)$/ });
      await expect(agree.or(submit)).toBeVisible();
      if (await agree.isVisible()) {
        await agree.click();
        await expect(agree).toHaveCount(0);
      }

      await expect(submit).toBeVisible();
      const startingDirection = (await submit.innerText()).trim();
      await expect(page.getByText('Location captured', { exact: false })).toBeVisible();

      const selfie = { name: 'selfie.png', mimeType: 'image/png', buffer: selfiePng64() };
      await page.locator('input[type="file"]').setInputFiles(selfie);
      await expect(page.getByRole('img', { name: 'Your selfie' })).toBeVisible();
      await submit.click();
      const firstResult = startingDirection === 'Check in' ? /^Checked in at / : /^Checked out at /;
      await expect(page.getByText(firstResult)).toBeVisible();
      await expect(page.getByText('Checked in. The photo was not sent.')).toHaveCount(0);

      if (startingDirection === 'Check in') {
        const checkout = page.getByRole('button', { name: 'Check out' });
        await expect(checkout).toBeVisible();
        await page.locator('input[type="file"]').setInputFiles(selfie);
        await expect(page.getByRole('img', { name: 'Your selfie' })).toBeVisible();
        await checkout.click();
        await expect(page.getByText(/^Checked out at /)).toBeVisible();
        await expect(page.getByText('Checked in. The photo was not sent.')).toHaveCount(0);
      }

      await page.setViewportSize({ width: 360, height: 780 });
      await fits(page);
      await capture(page, `h18-check-in-${shortSha}`);
      await captureBoth(page, `h18-check-in-${shortSha}`);
    });
  } finally {
    await employee?.context.close();
    await founder.context.close();
  }
});
