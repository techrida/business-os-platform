// @vitest-environment jsdom
import type { PurchaseRequestAttachmentView } from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../actions', () => ({
  updatePrFileAction: vi.fn(),
  removePrFileAction: vi.fn(),
}));

import { PrFiles } from './pr-files';

const PR = '11111111-1111-4111-8111-111111111111';

const file = (
  over: Partial<PurchaseRequestAttachmentView> = {},
): PurchaseRequestAttachmentView => ({
  id: '22222222-2222-4222-8222-222222222222',
  documentId: '33333333-3333-4333-8333-333333333333',
  versionId: '44444444-4444-4444-8444-444444444444',
  filename: 'quote.pdf',
  mimeType: 'application/pdf',
  kind: 'other',
  shareWithVendors: false,
  scanStatus: 'clean',
  addedByName: 'Asha Rai',
  createdAt: '2026-11-09T04:00:00.000Z',
  ...over,
});

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await mounted?.unmount();
});

const checkbox = (label: string) =>
  Array.from(mounted.container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')).find(
    (el) => el.closest('label')?.textContent?.includes(label) ?? false,
  );
const text = () => mounted.container.textContent ?? '';

it('shows No files yet and the Attach file button', async () => {
  mounted = await mountForm(<PrFiles prId={PR} files={[]} readOnly={false} isEmergency={false} />);
  expect(text()).toContain('No files yet');
  expect(text()).toContain('Attach file');
});

it('read-only shows the marks as text and no controls', async () => {
  mounted = await mountForm(
    <PrFiles prId={PR} files={[file({ shareWithVendors: true })]} readOnly isEmergency={false} />,
  );
  expect(text()).toContain('Shared with vendors');
  expect(mounted.container.querySelector('[role="checkbox"]')).toBeNull();
  expect(text()).not.toContain('Remove');
  expect(text()).not.toContain('Attach file');
});

it('the Emergency evidence box shows only on an emergency request', async () => {
  mounted = await mountForm(
    <PrFiles prId={PR} files={[file()]} readOnly={false} isEmergency={false} />,
  );
  expect(checkbox('Emergency evidence')).toBeUndefined();
  await mounted.unmount();
  mounted = await mountForm(<PrFiles prId={PR} files={[file()]} readOnly={false} isEmergency />);
  expect(checkbox('Emergency evidence')).toBeDefined();
});

it('an emergency evidence file cannot be shared', async () => {
  mounted = await mountForm(
    <PrFiles
      prId={PR}
      files={[file({ kind: 'emergency_evidence' })]}
      readOnly={false}
      isEmergency
    />,
  );
  expect(checkbox('Share with vendors')?.disabled).toBe(true);
});
