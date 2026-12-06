// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { InstallPrompt } from './install-prompt';

afterEach(() => {
  Reflect.deleteProperty(window, 'matchMedia');
});

function stubWidth(matches: boolean) {
  window.matchMedia = vi.fn(() => ({ matches })) as unknown as typeof window.matchMedia;
}

function installButton(container: HTMLElement): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Install Business OS',
  );
}

describe('InstallPrompt', () => {
  it('IP1 shows nothing until the browser offers installing', async () => {
    stubWidth(true);
    const view = await mountForm(<InstallPrompt />);
    try {
      expect(view.container.querySelector('button')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('IP2 on a wide screen the offer becomes one button that prompts once', async () => {
    stubWidth(true);
    const view = await mountForm(<InstallPrompt />);
    try {
      const prompt = vi.fn().mockResolvedValue(undefined);
      const event = new Event('beforeinstallprompt', { cancelable: true });
      Object.assign(event, {
        prompt,
        userChoice: Promise.resolve({ outcome: 'accepted', platform: 'web' }),
      });
      await act(() => {
        window.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(true);
      const button = installButton(view.container);
      expect(button).toBeDefined();
      await click(button ?? null);
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(installButton(view.container)).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });

  it('IP3 on a narrow screen the browser keeps its own prompt', async () => {
    stubWidth(false);
    const view = await mountForm(<InstallPrompt />);
    try {
      const event = new Event('beforeinstallprompt', { cancelable: true });
      await act(() => {
        window.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(false);
      expect(view.container.querySelector('button')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
