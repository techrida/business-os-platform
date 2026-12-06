// @vitest-environment jsdom
// The `Make primary` button on the vendor page: the form posts the contact and the version it was drawn at.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

import { MakePrimaryForm } from './make-primary-form';

const actions = vi.hoisted(() => ({ makePrimaryContactAction: vi.fn() }));
vi.mock('../actions', () => actions);

const VENDOR = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const hidden = (name: string) =>
  document.querySelector<HTMLInputElement>(`input[type="hidden"][name="${name}"]`)?.value;

describe('make primary form', () => {
  it('sends the contact and its version', async () => {
    mounted = await mountForm(
      <MakePrimaryForm
        vendorId={VENDOR}
        contactId={CONTACT}
        contactName="Ram Karki"
        version={3}
        idempotencyKey="k-1"
      />,
    );
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Make primary',
    );
    expect(button?.getAttribute('aria-label')).toBe('Make Ram Karki the primary contact');
    expect(hidden('vendorId')).toBe(VENDOR);
    expect(hidden('contactId')).toBe(CONTACT);
    expect(hidden('expectedVersion')).toBe('3');
    expect(hidden('idempotencyKey')).toBe('k-1');
  });
});
