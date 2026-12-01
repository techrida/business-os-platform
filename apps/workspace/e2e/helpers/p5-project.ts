import { existsSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { expect, type Page } from '@playwright/test';

export function projectId() {
  if (process.env.BOS_E2E_P5 !== '1') return undefined;
  if (process.env.BOS_E2E_P5_PROJECT_ID) return process.env.BOS_E2E_P5_PROJECT_ID;
  const path = resolve(process.env.BOS_E2E_P5_FIXTURE_IDS ?? '../../.dev/p5-fixture-ids.json');
  if (existsSync(path))
    return JSON.parse(readFileSync(path, 'utf8')).projectId as string | undefined;
}

export async function capture(page: Page, name: string) {
  const path = process.env.BOS_E2E_P5_EVIDENCE_DIR;
  if (path)
    await page.screenshot({
      path: join(path, `${name}-${page.viewportSize()!.width}.png`),
      fullPage: true,
    });
}

export async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
