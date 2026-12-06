import { BOS_LIGHT_ONLY } from '@bos/locale';
import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';

// Order matters: tokens first, our deliberate overrides of them, then the self-hosted font, then
// the base styles that use all three.
import '@/styles/tokens.css';
import '@/styles/token-overrides.css';
import '@fontsource-variable/outfit';
import '@/styles/globals.css';
// The same file the font's @font-face rule loads; the bundler gives its URL, so the preload and the CSS fetch match.
import outfitLatin from '@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2';

import { WorkspaceToaster } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';

export const metadata: Metadata = {
  title: 'Business OS',
};

// The vitals reporter is mounted in the signed-in `(app)` layout, not here: its receiver needs a
// session, so on the login and notice pages every beacon was a 401.
export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page renders per request, so each load gets its own nonce (src/proxy.ts).
  await connection();
  return (
    <html lang="en" data-theme={BOS_LIGHT_ONLY ? 'light' : undefined}>
      <head>
        {/* Start the Latin font with the HTML instead of after the stylesheet is parsed. */}
        <link
          rel="preload"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
          href={outfitLatin}
        />
      </head>
      <body>
        <TooltipProvider>{children}</TooltipProvider>
        <WorkspaceToaster />
      </body>
    </html>
  );
}
