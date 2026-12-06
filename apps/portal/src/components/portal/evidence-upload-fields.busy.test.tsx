// @vitest-environment jsdom
// C28: with two kinds uploading at once, the form stays blocked until both uploads finish.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { EvidenceUploadFields } from './evidence-upload-fields';

// Each rendered upload field records its busy callback, in render order (one per kind).
const busy = vi.hoisted(() => [] as Array<(value: boolean) => void>);
vi.mock('@/app/(portal)/projects/_components/direct-file-upload', () => ({
  isProcessing: () => false,
  DirectFileUpload: ({ onBusyChange }: { onBusyChange: (value: boolean) => void }) => {
    busy.push(onBusyChange);
    return null;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  busy.length = 0;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('keeps the form blocked while another kind is still uploading', () => {
  const blocked = vi.fn();
  act(() =>
    root.render(
      <EvidenceUploadFields
        quotationId="0f8fad5b-d9cb-469f-a165-70867728950e"
        kinds={['purchase_order', 'contract']}
        onBlockedChange={blocked}
      />,
    ),
  );
  const [purchaseOrder, contract] = busy.slice(0, 2);

  act(() => {
    purchaseOrder!(true);
    contract!(true);
  });
  act(() => contract!(false));
  expect(blocked).toHaveBeenLastCalledWith(true);

  act(() => purchaseOrder!(false));
  expect(blocked).toHaveBeenLastCalledWith(false);
});
