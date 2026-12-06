// @vitest-environment jsdom
import type { RfqAttachmentView } from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../../actions', () => ({ removeRfqFileAction: vi.fn() }));

import { RfqFiles } from './rfq-files';

const RFQ = '11111111-1111-4111-8111-111111111111';

const file = (over: Partial<RfqAttachmentView> = {}): RfqAttachmentView => ({
  id: '22222222-2222-4222-8222-222222222222',
  documentId: '33333333-3333-4333-8333-333333333333',
  versionId: '44444444-4444-4444-8444-444444444444',
  filename: 'spec.pdf',
  mimeType: 'application/pdf',
  scanStatus: 'clean',
  fromPurchaseRequest: false,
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

const text = () => mounted.container.textContent ?? '';
const buttonNamed = (name: string) =>
  Array.from(mounted.container.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
  );

it('shows each shared file with its scan state and origin', async () => {
  mounted = await mountForm(
    <RfqFiles
      rfqId={RFQ}
      files={[
        file(),
        file({
          id: '55555555-5555-4555-8555-555555555555',
          documentId: '66666666-6666-4666-8666-666666666666',
          filename: 'drawing.dwg',
          scanStatus: 'quarantined',
          fromPurchaseRequest: true,
        }),
      ]}
      readOnly
    />,
  );
  const list = mounted.container.querySelector('ul[aria-label="Files for vendors"]');
  expect(list?.querySelectorAll('li')).toHaveLength(2);
  expect(text()).toContain('spec.pdf');
  expect(text()).toContain('drawing.dwg');
  expect(text().split('From the purchase request')).toHaveLength(2);
  expect(text()).toContain('Checks passed');
  expect(text()).toContain('Scanning');
});

it('offers Share a file and Remove only when files can change', async () => {
  mounted = await mountForm(<RfqFiles rfqId={RFQ} files={[file()]} readOnly={false} />);
  expect(buttonNamed('Share a file')).toBeDefined();
  expect(buttonNamed('Remove spec.pdf')).toBeDefined();
  await mounted.unmount();

  mounted = await mountForm(<RfqFiles rfqId={RFQ} files={[file()]} readOnly />);
  expect(buttonNamed('Share a file')).toBeUndefined();
  expect(buttonNamed('Remove spec.pdf')).toBeUndefined();
  await mounted.unmount();

  mounted = await mountForm(<RfqFiles rfqId={RFQ} files={[]} readOnly={false} />);
  expect(text()).toContain('No files shared yet');
});
