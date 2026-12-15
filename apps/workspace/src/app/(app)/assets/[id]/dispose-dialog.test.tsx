// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { choose, click, fill, mountForm } from '@/test/form-interactions';

vi.mock('./dispose-actions', () => ({ disposeAssetAction: vi.fn() }));

const { DisposeDialog } = await import('./dispose-dialog');

const ASSET = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';
const TODAY = '2026-12-15';

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

it('W4 scraps have no proceeds; sale form data includes proceeds and the receiving account', async () => {
  mounted = await mountForm(
    <DisposeDialog
      assetId={ASSET}
      version={3}
      bankAccounts={[{ id: ACCOUNT, name: 'Operating account' }]}
      today={TODAY}
      idempotencyKey={KEY}
    />,
  );

  await click(mounted.container.querySelector('button'));
  const form = () => document.querySelector<HTMLFormElement>('#dispose-asset-form')!;
  expect(form().noValidate).toBe(true);
  expect(new FormData(form()).get('kind')).toBe('scrap');
  expect(new FormData(form()).has('proceeds')).toBe(false);
  expect(form().querySelector<HTMLInputElement>('input[name="disposedOn"]')?.value).toBe(TODAY);

  await choose(document.body, 'kind', 'Sale');
  const proceeds = document.querySelector<HTMLInputElement>('input[name="proceeds"]');
  expect(proceeds).not.toBeNull();
  await fill(proceeds, '1250.00');
  await choose(document.body, 'proceedsBankAccountId', 'Operating account');

  const body = new FormData(form());
  expect(body.get('assetId')).toBe(ASSET);
  expect(body.get('expectedVersion')).toBe('3');
  expect(body.get('idempotencyKey')).toBe(KEY);
  expect(body.get('kind')).toBe('sale');
  expect(body.get('proceeds')).toBe('1250.00');
  expect(body.get('proceedsBankAccountId')).toBe(ACCOUNT);
});
