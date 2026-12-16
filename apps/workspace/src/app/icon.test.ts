import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('the workspace ships the star tab icon', () => {
  const icon = readFileSync(new URL('./icon.svg', import.meta.url), 'utf8');
  expect(icon.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">')).toBe(
    true,
  );
  expect(icon).toContain('fill="#0f172a"');
});

it('the portal ships the same icon', () => {
  const workspace = readFileSync(new URL('./icon.svg', import.meta.url), 'utf8');
  const portal = readFileSync(new URL('../../../portal/src/app/icon.svg', import.meta.url), 'utf8');
  expect(portal).toBe(workspace);
});
