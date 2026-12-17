import { vi } from 'vitest';

// Next's `useRouter` throws outside a mounted app router, which is where every component test renders. A test that needs
// to see a navigation or a refresh mocks `next/navigation` itself and wins over this stub.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

// Every upload control warms the virus scanner when it mounts (X-C11): one POST to /api/documents/scanner/warm. Tests
// that count a component's own requests would see it, so it is off here; use-scanner-warm.test.tsx tests the real hook.
vi.mock('@/components/ui/use-scanner-warm', () => ({ useScannerWarm: () => undefined }));

// jsdom does not implement layout geometry on Range/Text/Element. ProseMirror/Tiptap calls
// getClientRects() and getBoundingClientRect() on Range, Text, and Element nodes when
// scrolling selections into view; stubbing missing methods keeps jsdom tests from throwing
// uncaught TypeErrors on asynchronous editor ticks.
function emptyRect(): DOMRect {
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    bottom: 0,
    right: 0,
    width: 0,
    height: 0,
    toJSON() {
      return this;
    },
  };
}

function emptyRectList(): DOMRectList {
  const list = Object.assign([] as DOMRect[], {
    item: () => null,
  });
  return list;
}

if (typeof Range !== 'undefined') {
  if (typeof Range.prototype.getClientRects !== 'function') {
    Range.prototype.getClientRects = emptyRectList;
  }
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Range.prototype.getBoundingClientRect = emptyRect;
  }
}

if (typeof Element !== 'undefined') {
  if (typeof Element.prototype.getClientRects !== 'function') {
    Element.prototype.getClientRects = emptyRectList;
  }
  if (typeof Element.prototype.getBoundingClientRect !== 'function') {
    Element.prototype.getBoundingClientRect = emptyRect;
  }
}

if (typeof Text !== 'undefined') {
  const proto = Text.prototype as Text & {
    getClientRects?: () => DOMRectList;
    getBoundingClientRect?: () => DOMRect;
  };
  if (typeof proto.getClientRects !== 'function') {
    proto.getClientRects = emptyRectList;
  }
  if (typeof proto.getBoundingClientRect !== 'function') {
    proto.getBoundingClientRect = emptyRect;
  }
}

if (typeof window !== 'undefined') {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
}

// jsdom has no ResizeObserver. Radix controls (the design-system Checkbox, Radio and Tooltip) measure
// their element with it, so a test that mounts one would throw without this no-op.
if (typeof window !== 'undefined' && typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// jsdom has no scrollIntoView; the member and option lists call it to keep the highlighted row visible.
if (typeof Element !== 'undefined' && typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => undefined;
}
