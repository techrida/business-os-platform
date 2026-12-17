// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const requestCodeAction = vi.hoisted(() => vi.fn());
vi.mock('../actions', () => ({ signAction: vi.fn(), requestCodeAction }));

const { SignForm } = await import('./sign-form');
let mounted: Awaited<ReturnType<typeof mountForm>> | null = null;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  requestCodeAction.mockReset().mockResolvedValue({
    ok: true,
    sentTo: 'c***@dev.bos.test',
    expiresAt: '2026-12-14T10:00:00Z',
  });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

it('Q4 enables signing only after consent, a signature and a six digit code', async () => {
  mounted = await mountForm(
    <SignForm
      contractId="00000000-0000-4000-8000-000000000001"
      documentSha256={'a'.repeat(64)}
      consentText="I have read and agree to this contract"
      consentTextVersion="2026-12"
    />,
  );
  const sign = () => mounted!.container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(sign().disabled).toBe(true);

  await fill(mounted.container.querySelector('input[autocomplete="name"]'), 'Dev Customer Admin');
  await click(mounted.container.querySelector('button[role="checkbox"]'));
  await click(
    [...mounted.container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Send code',
    ) ?? null,
  );
  await fill(mounted.container.querySelector('input[autocomplete="one-time-code"]'), '480913');
  expect(sign().disabled).toBe(false);

  await click(
    [...mounted.container.querySelectorAll('button[role="tab"]')].find(
      (button) => button.textContent === 'Draw your signature',
    ) ?? null,
  );
  expect(sign().disabled).toBe(true);
});

it('keeps checkbox controls out of the mobile full-width button rule so consent does not overflow', () => {
  const css = readFileSync(resolve(import.meta.dirname, '../sign.module.css'), 'utf8');
  expect(css).toContain(".page button:not([role='checkbox']):not([role='radio'])");
  expect(css).not.toMatch(/\.page button\s*,/);
});
