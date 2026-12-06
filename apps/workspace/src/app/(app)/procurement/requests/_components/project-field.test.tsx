// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';

import { choose, mountForm } from '@/test/form-interactions';

import { ProjectField } from './project-field';

const ALPHA = '11111111-1111-4111-8111-111111111111';
const BETA = '22222222-2222-4222-8222-222222222222';

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await mounted?.unmount();
});

const hidden = () =>
  mounted.container.querySelector<HTMLInputElement>('input[type="hidden"][name="projectId"]');

it('lists the options by code and name, writes the id to projectId', async () => {
  mounted = await mountForm(
    <ProjectField
      name="projectId"
      defaultValue=""
      options={[
        { id: ALPHA, code: 'PRJ-001', name: 'Website rebuild' },
        { id: BETA, code: 'PRJ-002', name: 'Warehouse fit-out' },
      ]}
      unavailable={false}
    />,
  );
  expect(hidden()?.value).toBe('');
  await choose(mounted.container, 'projectId', 'PRJ-002 · Warehouse fit-out');
  expect(hidden()?.value).toBe(BETA);
});

it('keeps the current project when the list is unavailable', async () => {
  mounted = await mountForm(
    <ProjectField name="projectId" defaultValue={ALPHA} options={[]} unavailable />,
  );
  expect(hidden()?.value).toBe(ALPHA);
  expect(mounted.container.textContent).toContain(
    'The project list could not be loaded. The current project is kept.',
  );
});
