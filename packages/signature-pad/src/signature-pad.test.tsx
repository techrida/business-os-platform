import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SignaturePad } from './signature-pad.js';

let root: Root;
let container: HTMLDivElement;
const onChange = vi.fn<(png: Blob | null) => void>();
const context = {
  beginPath: vi.fn(),
  clearRect: vi.fn(),
  lineTo: vi.fn(),
  moveTo: vi.fn(),
  stroke: vi.fn(),
};

async function mount(disabled = false) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(() => Promise.resolve(root.render(<SignaturePad onChange={onChange} disabled={disabled} />)));
  return container;
}

function pointer(type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperties(event, {
    clientX: { value: x },
    clientY: { value: y },
    pointerId: { value: 1 },
  });
  return event;
}

async function stroke(canvas: HTMLCanvasElement) {
  await act(() => {
    canvas.dispatchEvent(pointer('pointerdown', 10, 12));
    canvas.dispatchEvent(pointer('pointermove', 20, 24));
    canvas.dispatchEvent(pointer('pointerup', 20, 24));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  onChange.mockReset();
  context.beginPath.mockReset();
  context.clearRect.mockReset();
  context.lineTo.mockReset();
  context.moveTo.mockReset();
  context.stroke.mockReset();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 600,
    height: 200,
    left: 0,
    top: 0,
    right: 600,
    bottom: 200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'setPointerCapture', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
    configurable: true,
    value: (callback: BlobCallback) => callback(new Blob([], { type: 'image/png' })),
  });
});

afterEach(async () => {
  await act(() => Promise.resolve(root.unmount()));
  container.remove();
  vi.restoreAllMocks();
});

describe('SignaturePad', () => {
  it('renders a drawing area and a Clear button', async () => {
    const view = await mount();
    expect(view.querySelector('canvas[aria-label="Signature drawing area"]')).not.toBeNull();
    expect(view.querySelector('button')?.textContent).toBe('Clear');
    expect(view.querySelector('button')?.hasAttribute('disabled')).toBe(true);
  });

  it('a stroke gives a PNG', async () => {
    const view = await mount();
    const canvas = view.querySelector('canvas')!;
    await stroke(canvas);
    const png = onChange.mock.calls.at(-1)?.[0];
    expect(png).toBeInstanceOf(Blob);
    expect(png?.type).toBe('image/png');
    expect(view.querySelector('button')?.hasAttribute('disabled')).toBe(false);
  });

  it('Clear gives null; disabled draws nothing', async () => {
    const view = await mount();
    await stroke(view.querySelector('canvas')!);
    onChange.mockClear();
    await act(() => Promise.resolve((view.querySelector('button') as HTMLButtonElement).click()));
    expect(onChange).toHaveBeenCalledWith(null);

    await act(() => Promise.resolve(root.unmount()));
    container.remove();
    onChange.mockClear();
    const disabled = await mount(true);
    const canvas = disabled.querySelector('canvas')!;
    await stroke(canvas);
    expect(onChange).not.toHaveBeenCalled();
    expect(disabled.querySelector('button')?.hasAttribute('disabled')).toBe(true);
  });
});
