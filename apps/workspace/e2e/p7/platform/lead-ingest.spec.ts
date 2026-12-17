import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import https from 'node:https';

import { apiOrigin, devCaFile } from '../../helpers/api';
import { signInAs } from '../../helpers/memo-flow';

function httpsPost(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'content-length': Buffer.byteLength(body).toString() },
        ca: readFileSync(devCaFile()),
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
        res.on('error', reject);
      },
    );
    req.setTimeout(10_000, () => req.destroy(new Error(`POST ${url} timed out`)));
    req.on('error', reject);
    req.end(body);
  });
}

test("the website sends a lead with an API client's token and it shows in the Leads list as Website", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now().toString(36);
  const clientName = 'QA website ' + stamp;
  const company = 'Website Lead ' + stamp;
  const { context, page } = await signInAs(browser, baseURL!, 'founder');
  try {
    let token = '';
    let clientId = '';
    let tokenUrl = '';
    let scope = '';

    await test.step('open API clients', async () => {
      await page.goto('/settings/integrations/api-clients');
      await expect(page.getByRole('heading', { level: 1, name: 'API clients' })).toBeVisible();
    });

    await test.step('create a client that can create leads', async () => {
      await page.getByRole('button', { name: 'New API client' }).click();
      await page.getByLabel('Name').fill(clientName);
      const createLeads = page.getByRole('checkbox', { name: 'Create leads' });
      if (!(await createLeads.isChecked())) await createLeads.click();
      await page.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(page.getByText('This token is shown once. Copy it now.')).toBeVisible();
    });

    await test.step('read the one-time client credentials and public token endpoint values', async () => {
      token = (await page.getByTestId('token-once-value').textContent()) ?? '';
      clientId = (await page.getByTestId('api-client-id-value').textContent()) ?? '';
      tokenUrl = (await page.getByTestId('api-client-token-url-value').textContent()) ?? '';
      scope = (await page.getByTestId('api-client-scope-value').textContent()) ?? '';
      expect(token.length).toBeGreaterThan(0);
      expect(clientId.length).toBeGreaterThan(0);
      expect(tokenUrl.length).toBeGreaterThan(0);
      expect(scope.length).toBeGreaterThan(0);
      await page.getByRole('button', { name: 'Done' }).click();
    });

    let access = '';
    await test.step('exchange the client credentials for an access token', async () => {
      const credentials = Buffer.from(
        `${encodeURIComponent(clientId)}:${encodeURIComponent(token)}`,
      ).toString('base64');
      const response = await httpsPost(
        tokenUrl,
        {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: 'Basic ' + credentials,
        },
        new URLSearchParams({ grant_type: 'client_credentials', scope }).toString(),
      );
      expect(response.status).toBe(200);
      const parsed = JSON.parse(response.body) as { access_token?: unknown };
      expect(typeof parsed.access_token).toBe('string');
      access = typeof parsed.access_token === 'string' ? parsed.access_token : '';
      expect(access.length).toBeGreaterThan(0);
    });

    await test.step('post the website lead and replay its idempotency key', async () => {
      const body = JSON.stringify({
        companyName: company,
        contactName: 'Web Visitor',
        email: `visitor-${stamp}@example.test`,
        message: 'Asked for a quote from the website.',
        externalRef: `qa-${stamp}`,
      });
      const headers = {
        authorization: `Bearer ${access}`,
        'content-type': 'application/json',
        'idempotency-key': `qa-${stamp}`,
      };
      const first = await httpsPost(`${apiOrigin()}/v1/public/leads`, headers, body);
      expect(first.status, first.body).toBe(201);
      const result = JSON.parse(first.body) as { created?: unknown; id?: unknown };
      expect(result.created).toBe(true);
      expect(typeof result.id).toBe('string');

      const replay = await httpsPost(`${apiOrigin()}/v1/public/leads`, headers, body);
      expect(replay.status).toBe(201);
      expect(replay.body).toBe(first.body);
    });

    await test.step('find the lead in the list with source Website', async () => {
      await page.goto('/leads?q=' + encodeURIComponent(company));
      const row = page.getByRole('row').filter({ hasText: company });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText('Website');
    });

    await test.step('revoke the temporary API client', async () => {
      await page.goto('/settings/integrations/api-clients');
      const row = page.getByRole('row').filter({ hasText: clientName });
      await page.getByRole('button', { name: `Revoke ${clientName}` }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Revoke API client' }).click();
      await expect(row).toContainText('Revoked');
    });
  } finally {
    await context.close();
  }
});
