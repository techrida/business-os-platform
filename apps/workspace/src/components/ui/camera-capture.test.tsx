// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

const resize = vi.hoisted(() => ({ shrinkImage: vi.fn() }));
vi.mock('./image-resize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./image-resize')>()),
  shrinkImage: resize.shrinkImage,
}));

const { CameraCapture } = await import('./camera-capture');
const { ImageRefusal } = await import('./image-resize');

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  resize.shrinkImage.mockReset();
  resize.shrinkImage.mockImplementation((file: File) => Promise.resolve(file));
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

async function choose(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
}

const buttons = (root: HTMLElement) =>
  [...root.querySelectorAll('button')].map((b) => b.textContent);

describe('CameraCapture', () => {
  it('opens the camera input, shrinks the picture and passes it on', async () => {
    const onCapture = vi.fn();
    mounted = await mountForm(
      <CameraCapture label="Receipt" facing="environment" allowFilePick onCapture={onCapture} />,
    );
    const { container } = mounted;
    const camera = container.querySelector<HTMLInputElement>(
      'input[type="file"][capture="environment"]',
    );
    expect(camera).not.toBeNull();
    expect(buttons(container)).toEqual(['Take photo', 'Choose a file']);

    const photo = new File(['x'], 'r1.png', { type: 'image/png' });
    await choose(camera!, photo);
    expect(resize.shrinkImage).toHaveBeenCalledWith(photo);
    expect(onCapture).toHaveBeenCalledWith(photo);
    expect(buttons(container)[0]).toBe('Retake');

    resize.shrinkImage.mockRejectedValueOnce(new ImageRefusal('Not a picture'));
    await choose(camera!, new File(['x'], 'notes.txt', { type: 'text/plain' }));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Not a picture');
    expect(onCapture).toHaveBeenCalledTimes(1);
    await mounted.unmount();

    mounted = await mountForm(
      <CameraCapture
        label="Receipt"
        facing="environment"
        allowFilePick={false}
        onCapture={onCapture}
      />,
    );
    expect(buttons(mounted.container)).not.toContain('Choose a file');
  });
});
