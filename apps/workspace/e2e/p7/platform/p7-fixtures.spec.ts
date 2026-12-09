// p7Api: a P7 spec gets its records through Workspace Route Handlers as a seeded person, without the sign-in form.
import { expect, test } from '@playwright/test';

import { p7Api } from '../../helpers/p7-fixtures';
import { persona } from '../../helpers/personas';

test.skip(
  process.env.BOS_E2E_NEXT_DEV !== '1',
  'needs the dev-tools build of the Workspace; set BOS_E2E_NEXT_DEV=1',
);

test('p7 fixtures: p7Api signs a seeded person in without the sign-in form', async ({
  request,
}) => {
  const api = await p7Api(request, 'sales');
  const me = await api.get<{ roles: string[] }>('/dev/api/whoami');
  expect(me.roles).toContain(persona('sales').role);
});

test('p7 fixtures: p7Api reads a Workspace route as that person', async ({ request }) => {
  const api = await p7Api(request, 'founder');
  const projects = await api.get<{ items: unknown[]; total: number }>('/api/projects');
  expect(typeof projects).toBe('object');
  expect(projects).not.toBeNull();
  expect(Array.isArray(projects.items)).toBe(true);
  expect(projects.total).toBeGreaterThan(0);
  // The fixture that used to break the strict project-list parser must itself
  // be visible through this real route, not filtered out or replaced by an empty response.
  const c23 = await api.get<{ items: unknown[]; total: number }>('/api/projects?q=PRJ-QA-C23');
  expect(c23.total).toBe(1);
  expect(c23.items).toEqual([expect.objectContaining({ code: 'PRJ-QA-C23' })]);
});

test('p7 fixtures: a refused post names the status and the reason', async ({ request }) => {
  const api = await p7Api(request, 'sales');
  await expect(api.post('/api/projects', {})).rejects.toThrow(
    /^POST \/api\/projects answered 403: .*Only Founder, Management, or PMO/,
  );
});

test('p7 fixtures: p7Api refuses a path on the API host', async ({ request }) => {
  const api = await p7Api(request, 'founder');
  await expect(api.get('/v1/me')).rejects.toThrow(/Workspace routes only/);
  await expect(api.get('api/projects')).rejects.toThrow(/Workspace routes only/);
});
