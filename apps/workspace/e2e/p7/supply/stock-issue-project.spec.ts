import { expect, test, type APIRequestContext } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { p7Api } from '../../helpers/p7-fixtures';
import { selectByLabel } from '../../helpers/select';

const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

async function ensureOpenProject(request: APIRequestContext): Promise<void> {
  const api = await p7Api(request, 'founder');
  const existing = await api.get<{ items: unknown[]; total: number }>(
    '/api/projects?status=planned&status=active&status=on_hold&status=awaiting_customer&status=uat',
  );
  if (existing.total > 0) return;
  const me = await api.get<{ userId: string }>('/dev/api/whoami');
  const created = await api.post<{ id: string; version: number }>('/api/projects', {
    name: `E2E stock issue project ${Date.now()}`,
    type: 'service',
    customerPartyId: null,
    projectManagerUserId: me.userId,
    description: 'Open project for stock issue form browser check',
  });
  await api.post(`/api/projects/${encodeURIComponent(created.id)}/plan`, {
    expectedVersion: created.version,
  });
}

test('the warehouse person opens issues and the new issue form', async ({
  browser,
  baseURL,
  request,
}) => {
  test.setTimeout(120_000);
  await ensureOpenProject(request);
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  const { page } = founder;
  try {
    await page.goto('/inventory/issues');
    await expect(page.getByRole('heading', { level: 1, name: 'Issues' })).toBeVisible();
    await expect(
      page.getByRole('table', { name: 'Issues' }).or(page.getByText('No issues yet')),
    ).toBeVisible();

    await page.goto('/inventory/issues/new');
    await expect(page.getByRole('heading', { level: 1, name: 'New issue' })).toBeVisible();
    await expect(page.getByRole('radiogroup', { name: 'Purpose' })).toBeVisible();
    await expect(selectByLabel(page, 'Project')).toBeVisible();
    await page.getByRole('button', { name: 'Add line' }).click();
    await expect(page.getByText('Line 2')).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/inventory/issues');
    await fits(page);
    await page.goto('/inventory/issues/new');
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto('/inventory/issues');
    await captureBoth(page, `s30-issues-${shortSha}`);
    await page.goto('/inventory/issues/new');
    await captureBoth(page, `s30-new-issue-${shortSha}`);
  } finally {
    await founder.context.close();
  }
});
