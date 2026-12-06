import type { MetadataRoute } from 'next';

import {
  PWA_BACKGROUND_COLOR,
  PWA_DESCRIPTION,
  PWA_ICON_SIZES,
  PWA_NAME,
  PWA_SHORT_NAME,
  PWA_THEME_COLOR,
} from '@/lib/pwa';

/** Served at /manifest.webmanifest; Next.js adds the <link rel="manifest"> to every page. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: PWA_NAME,
    short_name: PWA_SHORT_NAME,
    description: PWA_DESCRIPTION,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: PWA_BACKGROUND_COLOR,
    theme_color: PWA_THEME_COLOR,
    icons: [
      ...PWA_ICON_SIZES.map((size) => ({
        src: `/icons/${size}`,
        sizes: `${size}x${size}`,
        type: 'image/png',
        purpose: 'any' as const,
      })),
      { src: '/icons/512', sizes: '512x512', type: 'image/png', purpose: 'maskable' as const },
    ],
  };
}
