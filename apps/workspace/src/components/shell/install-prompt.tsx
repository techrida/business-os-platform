'use client';

import { useEffect, useState, type ReactElement } from 'react';

import { Button } from '@/components/ui/button';
import { INSTALL_LABEL, INSTALL_MEDIA_QUERY, registerServiceWorker } from '@/lib/pwa';

/** Chromium's install event. It is not in TypeScript's DOM library. */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

/**
 * Registers the service worker and, on a wide screen where the browser offers installing, shows one small
 * "Install Business OS" button. Shows nothing otherwise. On a phone the browser's own prompt stays.
 */
export function InstallPrompt(): ReactElement | null {
  const [offer, setOffer] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    registerServiceWorker();
  }, []);

  useEffect(() => {
    const onOffer = (event: Event) => {
      // Chrome shows its own prompt below the header's width.
      if (!window.matchMedia(INSTALL_MEDIA_QUERY).matches) return;
      event.preventDefault();
      setOffer(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setOffer(null);
    window.addEventListener('beforeinstallprompt', onOffer);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onOffer);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (offer === null) return null;

  async function install(event: BeforeInstallPromptEvent) {
    try {
      await event.prompt();
      await event.userChoice;
    } finally {
      // The browser allows one prompt per event.
      setOffer(null);
    }
  }

  return (
    <Button type="button" variant="secondary" size="small" onClick={() => void install(offer)}>
      {INSTALL_LABEL}
    </Button>
  );
}
